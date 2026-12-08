package io.cloudy.app.data

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import io.cloudy.app.BuildConfig
import io.cloudy.app.MainActivity
import java.security.MessageDigest
import java.security.SecureRandom
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * "Sign in with a passkey" (server 2.7+). Android lets an app use passkeys only for web addresses that publish the
 * app's Digital Asset Links, which a self-hosted server doesn't; so the app opens the server's own /app-signin page in
 * a Custom Tab, the passkey is used there, and the page sends the app back to `<applicationId>://signin?code=…&state=…`
 * ([PasskeyReturnActivity]). The code is bound to a PKCE challenge (RFC 7636, S256): only this app holds the verifier,
 * and swaps code + verifier for a device token (`POST /api/auth/code`).
 *
 * The verifier and state live in the sign-in screen's saved state (they survive process death while the browser is in
 * front); this object only carries the answer from [PasskeyReturnActivity] to that screen.
 */
object PasskeySignIn {
    /** One sign-in attempt: [verifier] stays in the app, [challenge] = base64url(SHA-256(verifier)) goes to the page. */
    class Start(val verifier: String, val challenge: String, val state: String)

    /** The answer the page sent back, until the sign-in screen takes it. */
    private val _returned = MutableStateFlow<Uri?>(null)
    val returned: StateFlow<Uri?> = _returned

    private val random = SecureRandom()

    private fun base64url(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)

    fun challengeOf(verifier: String): String =
        base64url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))

    fun newStart(): Start {
        val verifier = base64url(ByteArray(32).also(random::nextBytes))
        return Start(verifier, challengeOf(verifier), base64url(ByteArray(16).also(random::nextBytes)))
    }

    /** The app's own address the page sends the answer to: `io.cloudy.app` (Play) or `io.cloudy.app.debug`. */
    val scheme: String get() = BuildConfig.APPLICATION_ID

    fun pageUrl(server: String, start: Start, device: String): Uri =
        Uri.parse(server.trimEnd('/') + "/app-signin").buildUpon()
            .appendQueryParameter("challenge", start.challenge)
            .appendQueryParameter("state", start.state)
            .appendQueryParameter("redirect", scheme)
            .appendQueryParameter("device", device)
            .build()

    /**
     * Opens the page in a Custom Tab (in this app's task, so the answer can close it), or in the browser when none
     * supports Custom Tabs. Answers false when nothing on the phone can open it.
     */
    fun open(context: Context, page: Uri): Boolean = try {
        val browser = CustomTabsClient.getPackageName(context, null)
        if (browser != null) {
            CustomTabsIntent.Builder().setShowTitle(true).setShareState(CustomTabsIntent.SHARE_STATE_OFF).build()
                .apply { intent.setPackage(browser) }.launchUrl(context, page)
        } else {
            context.startActivity(Intent(Intent.ACTION_VIEW, page).apply { if (context !is Activity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) })
        }
        true
    } catch (_: ActivityNotFoundException) {
        false
    }

    /**
     * The state of the attempt under way, kept in a small preferences file so an answer that arrives after the system
     * ended the app (the browser was in front) is still recognised; no entry = no attempt, and every answer is dropped.
     */
    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences("passkey", Context.MODE_PRIVATE)

    fun begin(context: Context, state: String) = prefs(context).edit().putString("state", state).apply()

    fun forget(context: Context) = prefs(context).edit().remove("state").apply()

    /**
     * Called by [PasskeyReturnActivity] with `<scheme>://signin?…`. Answers whether it is taken: another app can send
     * the same address, and an answer that isn't for the attempt under way is dropped without bringing the app forward.
     */
    internal fun deliver(context: Context, uri: Uri): Boolean {
        if (uri.scheme != scheme || uri.host != "signin") return false
        val state = runCatching { uri.getQueryParameter("state") }.getOrNull() ?: return false
        if (state != prefs(context).getString("state", null)) return false
        _returned.value = uri
        return true
    }

    /** The waiting answer, once. */
    fun take(): Uri? {
        val uri = _returned.value
        _returned.compareAndSet(uri, null)
        return uri
    }
}

/**
 * Receives `<applicationId>://signin?…` from the sign-in page, hands it to [PasskeySignIn] and brings the app's own
 * screen back: CLEAR_TOP closes the Custom Tab above it and delivers to the existing MainActivity (onNewIntent) instead
 * of starting a second copy of the app. Shows nothing.
 */
class PasskeyReturnActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val data = intent?.data
        if (data == null || !PasskeySignIn.deliver(this, data)) {
            finish()
            return
        }
        // NEW_TASK: when the page was opened in a plain browser, this activity runs in the browser's task; the app's
        // screen must come back in its own task, not start a second copy there.
        startActivity(Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        finish()
    }
}
