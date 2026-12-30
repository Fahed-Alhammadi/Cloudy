package io.cloudy.app.ui

import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Pin
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.produceState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.cloudy.app.BuildConfig
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.ApiException
import io.cloudy.app.data.PasskeySignIn
import io.cloudy.app.data.PrivateHost
import io.cloudy.app.data.TokenResponse
import io.cloudy.app.work.BackupSettings
import io.cloudy.app.work.Jobs
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Runs [work], trying again a few times when the connection itself failed (not when the server answered): on the
 * very first use a phone may still be showing its "allow network access" dialog, and the user's answer arrives
 * seconds later.
 */
suspend fun <T> retryingConnection(attempts: Int = 4, work: suspend () -> T): T {
    var attempt = 0
    while (true) {
        try { return work() } catch (e: IOException) {
            if (++attempt >= attempts) throw e
            delay(attempt * 1500L)
        }
    }
}

@Composable
fun LoginScreen() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    // Everything typed survives rotation and process death (the password too: it stays in this app's saved state).
    var server by rememberSaveable { mutableStateOf(Services.session.lastServer.ifEmpty { "https://" }) }
    var user by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    var needCode by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by rememberSaveable { mutableStateOf<String?>(null) }
    // Passkey sign-in (server 2.7+): the attempt waiting for the server's page to answer. Saved, so the answer still
    // finds it after the system ended the app while the browser was in front.
    var pkServer by rememberSaveable { mutableStateOf<String?>(null) }
    var pkVerifier by rememberSaveable { mutableStateOf<String?>(null) }
    var pkState by rememberSaveable { mutableStateOf<String?>(null) }
    /** Asking the server whether it offers passkeys, or swapping the page's code for a token. */
    var pkBusy by remember { mutableStateOf(false) }
    val waiting = pkState != null
    val locked = busy || pkBusy || waiting
    val device = "${Build.MANUFACTURER} ${Build.MODEL}"

    /** The address as typed, with https:// when no scheme was given. */
    fun serverUrl(): String {
        val url = server.trim().trimEnd('/')
        return if (url.startsWith("http://") || url.startsWith("https://")) url else "https://$url"
    }

    /** Password and passkey sign-ins end the same way. */
    suspend fun signedIn(url: String, r: TokenResponse) {
        // Another account (or server: node ids are per server) signed in here before: its offline copies go.
        // Photo backup is turned off only for another user; the same user at a new address keeps it.
        if (Services.session.isOtherUser(r.user.id)) BackupSettings(context).enabled = false
        if (Services.session.isOtherAccount(url, r.user.id)) {
            Services.offline.clearAll()
            // The same user name can be on another server: what the backup noted as uploaded (and an upload id to
            // resume) belongs to the old address. Start over: on the same server at a new address the next run finds
            // the photos already there by name and size and uploads nothing twice.
            BackupSettings(context).forgetProgress()
        }
        Services.session.signIn(url, r.token, r.user)
        Jobs.schedule(context)
        // Uploads that were waiting when the server ended the last sign-in go on; another account's go away.
        val app = context.applicationContext
        Services.appScope.launch { Uploads.resume(app) }
    }

    fun submit() {
        val url = serverUrl()
        // Plain http:// would send the password and the device token in the clear: only on the local network.
        if (url.startsWith("http://") && !PrivateHost.isPrivateHost(runCatching { java.net.URI(url).host ?: "" }.getOrDefault(""))) {
            error = context.getString(R.string.login_https_required)
            return
        }
        busy = true
        error = null
        scope.launch {
            try {
                val r = retryingConnection {
                    Services.api.checkServer(url)
                    Services.api.login(url, user.trim(), password, device, if (needCode) code else null)
                }
                signedIn(url, r)
            } catch (e: ApiException) {
                // Also 403 passkeyRequired: the server's text says to use the passkey (the button below).
                if (e.twoFactor && !needCode) needCode = true else error = e.message
            } catch (e: Exception) {
                error = context.getString(R.string.login_cannot_reach, e.message ?: "")
            } finally {
                busy = false
            }
        }
    }

    fun forgetAttempt() { pkServer = null; pkVerifier = null; pkState = null; PasskeySignIn.forget(context) }

    fun passkey() {
        if (locked) return // a second tap while the first is under way
        val url = serverUrl()
        // The page needs a secure address for passkeys anyway, and the device token comes back over this connection.
        // Debug builds allow http:// so the flow can be tried against a local test server.
        if (url.startsWith("http://") && !BuildConfig.DEBUG) {
            error = context.getString(R.string.login_passkey_https)
            return
        }
        pkBusy = true
        error = null
        scope.launch {
            try {
                // A server before 2.7 has no /api/auth/options (or no appPasskeys in it).
                val options = try { retryingConnection { Services.api.authOptions(url) } } catch (e: ApiException) { if (e.status == 404 && e.said) null else throw e }
                if (options?.appPasskeys != true) {
                    error = context.getString(R.string.login_passkey_old_server)
                    return@launch
                }
                val start = PasskeySignIn.newStart()
                PasskeySignIn.take() // an answer left from an earlier attempt is not this one's
                pkServer = url
                pkVerifier = start.verifier
                pkState = start.state
                PasskeySignIn.begin(context, start.state)
                if (!PasskeySignIn.open(context, PasskeySignIn.pageUrl(url, start, device))) {
                    forgetAttempt()
                    error = context.getString(R.string.login_passkey_no_browser)
                }
            } catch (e: ApiException) {
                error = e.message
            } catch (e: Exception) {
                error = context.getString(R.string.login_cannot_reach, e.message ?: "")
            } finally {
                pkBusy = false
            }
        }
    }

    /** The page answered (or something else opened the app's sign-in address): only this attempt's answer counts. */
    fun passkeyReturned(answer: Uri) {
        val url = pkServer
        val verifier = pkVerifier
        val expected = pkState
        forgetAttempt()
        if (url == null || verifier == null || expected == null || answer.getQueryParameter("state") != expected) return
        val code = answer.getQueryParameter("code")
        when {
            !code.isNullOrEmpty() -> {
                pkBusy = true
                error = null
                // Not retried: the server drops the code at its first use. In the app's scope, so turning the phone
                // while the code is swapped can't cancel it halfway (the code would be used up and the token lost).
                Services.appScope.launch {
                    try {
                        signedIn(url, Services.api.exchangeCode(url, code, verifier, device))
                    } catch (e: ApiException) {
                        error = e.message
                    } catch (e: Exception) {
                        error = context.getString(R.string.login_cannot_reach, e.message ?: "")
                    } finally {
                        pkBusy = false
                    }
                }
            }
            answer.getQueryParameter("error") == "unsupported" -> error = context.getString(R.string.login_passkey_unsupported)
            else -> Unit // Cancel on the page: back to the form, nothing to say
        }
    }

    val returned by PasskeySignIn.returned.collectAsState()
    LaunchedEffect(returned) { if (returned != null) PasskeySignIn.take()?.let(::passkeyReturned) }

    // The page was closed without an answer: the form is usable again when the app comes back. "Back" = a resume after
    // this screen was stopped, or the first resume of a screen restored while waiting (rotation or process death with
    // the browser in front). An answer is handed over before the app resumes, so it is never mistaken for a close.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val restoredWaiting = remember { waiting }
    DisposableEffect(lifecycle) {
        var away = restoredWaiting
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> away = true
                Lifecycle.Event.ON_RESUME -> {
                    if (away && pkState != null && PasskeySignIn.returned.value == null) forgetAttempt()
                    away = false
                }
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }

    // Reach the server as soon as its address is typed: some phones ask whether the app may use the network on its
    // first connection, and this way that question comes before "Log in" instead of failing the first attempt.
    LaunchedEffect(server) {
        val url = server.trim().trimEnd('/')
        val host = url.substringAfter("://", "").substringBefore('/')
        if (host.length < 4 || !(host.contains('.') || host.contains(':'))) return@LaunchedEffect
        delay(1200)
        runCatching { Services.api.checkServer(if (url.contains("://")) url else "https://$url") }
    }

    val hasServer = server.trim().substringAfter("://").substringBefore('/').isNotBlank()
    // The form waits while a passkey sign-in is under way (its page is open in the browser).
    val fieldsOn = !pkBusy && !waiting

    // Board 01: the mark and the name, "Log in" and one line on what to enter, the three fields with their icons,
    // the button, then help for people without a server. No permission screen before it (store rules): the network
    // question some phones ask comes from the address probe above.
    GlassScaffold(above = true) { pad ->
        Column(
            Modifier.fillMaxSize().padding(pad).imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Column(Modifier.widthIn(max = 440.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.padding(start = 8.dp, top = 24.dp).semantics(mergeDescendants = true) { heading() }, verticalAlignment = Alignment.CenterVertically) {
                    Image(painterResource(R.drawable.ic_cloudy_logo), null, modifier = Modifier.width(46.dp))
                    Text("Cloudy", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 10.dp))
                }
                Text(stringResource(R.string.login_button), Modifier.padding(start = 8.dp, top = 20.dp).semantics { heading() }, style = MaterialTheme.typography.displaySmall)
                Text(stringResource(R.string.login_intro), Modifier.padding(start = 8.dp, end = 8.dp, bottom = 4.dp), style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                // Looked at again and again: files that were still being copied when the sign-in ended are noted one after the other.
                val waitingFiles by produceState(0) { while (true) { value = withContext(Dispatchers.IO) { Services.kept.waiting() }; delay(1000) } }
                if (waitingFiles > 0) Text(pluralStringResource(R.plurals.login_uploads_wait, waitingFiles, waitingFiles),
                    Modifier.padding(start = 8.dp, end = 8.dp, bottom = 4.dp), style = MaterialTheme.typography.bodyMedium)
                // The form is one panel, up to the ways to sign in.
                Column(Modifier.fillMaxWidth().panel(radius = 24.dp).padding(horizontal = 18.dp, vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(server, { server = it }, enabled = fieldsOn, label = { Text(stringResource(R.string.login_server)) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                    leadingIcon = { Icon(Icons.Outlined.Language, null) },
                    supportingText = { Text(stringResource(R.string.login_server_hint)) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false, imeAction = ImeAction.Next), colors = fieldColors())
                OutlinedTextField(user, { user = it }, enabled = fieldsOn, label = { Text(stringResource(R.string.username)) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                    leadingIcon = { Icon(Icons.Outlined.Person, null) },
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Next), colors = fieldColors())
                PasswordField(password, { password = it }, stringResource(R.string.login_password), Modifier.fillMaxWidth(), enabled = fieldsOn,
                    imeAction = ImeAction.Go,
                    keyboardActions = androidx.compose.foundation.text.KeyboardActions(onGo = { if (!locked) submit() }),
                    leadingIcon = { Icon(Icons.Outlined.Lock, null) })
                if (needCode) {
                    OutlinedTextField(code, { code = it }, enabled = fieldsOn, label = { Text(stringResource(R.string.login_code)) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                        leadingIcon = { Icon(Icons.Outlined.Pin, null) },
                        supportingText = { Text(stringResource(R.string.login_code_hint)) },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Go),
                        keyboardActions = androidx.compose.foundation.text.KeyboardActions(onGo = { if (!locked) submit() }), colors = fieldColors())
                }
                // The error opens in place (and is announced by TalkBack) instead of making the form jump.
                androidx.compose.animation.AnimatedVisibility(error != null) {
                    val shown = remember { arrayOf("") }
                    error?.let { shown[0] = it }
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.errorContainer).padding(horizontal = 14.dp, vertical = 12.dp)
                        .semantics { liveRegion = androidx.compose.ui.semantics.LiveRegionMode.Polite }, verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.ErrorOutline, null, tint = MaterialTheme.colorScheme.onErrorContainer, modifier = Modifier.size(20.dp))
                        Text(shown[0], color = MaterialTheme.colorScheme.onErrorContainer, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(start = 10.dp))
                    }
                }
                PrimaryButton(onClick = ::submit, enabled = !locked && user.isNotBlank() && password.isNotEmpty() && server.length > 8,
                    modifier = Modifier.padding(top = 4.dp).fillMaxWidth().heightIn(min = 56.dp)) {
                    if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    else Text(stringResource(R.string.login_button), style = MaterialTheme.typography.titleMedium)
                }
                // Passkey sign-in through the server's own page (server 2.7+), once there is an address to open.
                if (hasServer) {
                    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        HorizontalDivider(Modifier.weight(1f))
                        Text(stringResource(R.string.login_or), Modifier.padding(horizontal = 12.dp), style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                        HorizontalDivider(Modifier.weight(1f))
                    }
                    // Outlined like the text fields (the default outline is too faint to read as a button).
                    OutlinedButton(onClick = ::passkey, enabled = !locked, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
                        border = androidx.compose.foundation.BorderStroke(1.dp,
                            if (!locked) MaterialTheme.colorScheme.outline else MaterialTheme.colorScheme.outlineVariant)) {
                        // Progress while the server is asked, its page is open, and the code is swapped.
                        if (pkBusy || waiting) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                        else {
                            Icon(Icons.Outlined.Key, null, Modifier.size(20.dp))
                            Text(stringResource(R.string.login_passkey), Modifier.padding(start = 10.dp), style = MaterialTheme.typography.titleMedium)
                        }
                    }
                    // The page's window can close without the app noticing (a window on a Chromebook or a desktop):
                    // a way out of the waiting form.
                    if (waiting && !pkBusy) {
                        TextButton(onClick = ::forgetAttempt, modifier = Modifier.align(Alignment.CenterHorizontally)) { Text(stringResource(R.string.cancel)) }
                    }
                }
                }
                // Password reset by email happens on the web (the link in the email opens the browser anyway).
                TextButton(enabled = server.length > 8 && !locked, onClick = {
                    var url = server.trim().trimEnd('/')
                    if (!url.startsWith("http://") && !url.startsWith("https://")) url = "https://$url"
                    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("$url/#/forgot"))) }
                }, modifier = Modifier.align(Alignment.CenterHorizontally)) { Text(stringResource(R.string.login_forgot)) }
                Text(stringResource(R.string.login_token_note), Modifier.fillMaxWidth().padding(horizontal = 8.dp),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                // Cloudy is a client for your own server: new users land here without one, so point them at the install guide.
                TextButton(onClick = { openUrl(context, INSTALL_URL) }, modifier = Modifier.padding(top = 8.dp).align(Alignment.CenterHorizontally)) {
                    Text(stringResource(R.string.login_no_server), style = MaterialTheme.typography.titleSmall)
                }
            }
        }
    }
}
