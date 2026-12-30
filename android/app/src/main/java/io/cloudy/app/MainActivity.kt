package io.cloudy.app

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.core.content.IntentCompat
import androidx.core.os.BundleCompat
import androidx.core.view.WindowCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.cloudy.app.data.AppLock
import io.cloudy.app.data.SafeName
import io.cloudy.app.ui.queryName
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import io.cloudy.app.ui.CloudyTheme
import io.cloudy.app.ui.LockScreen
import io.cloudy.app.ui.LoginScreen
import io.cloudy.app.ui.MainScreen

// FragmentActivity (a ComponentActivity) because the app lock's BiometricPrompt needs one.
class MainActivity : FragmentActivity() {
    /** Files handed to us via "Share to Cloudy"; every folder you can add to offers to upload them. */
    val sharedUris = mutableStateOf<List<Uri>>(emptyList())
    /** Counts the shares that arrived while the app was open: each brings the Files tab to the front, where the offer is. */
    private val shareArrivals = mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Edge-to-edge: bar colors/icons come from the theme (themes.xml says why not enableEdgeToEdge()).
        WindowCompat.setDecorFitsSystemWindows(window, false)
        // A share is handled once: after rotation the pending files come from the saved state (the intent would
        // offer the same files again after they were uploaded), and reopening from Recents doesn't repeat it.
        if (savedInstanceState != null) {
            sharedUris.value = BundleCompat.getParcelableArrayList(savedInstanceState, "shared", Uri::class.java).orEmpty()
        } else if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) handleShare(intent)
        if (!swept) {
            swept = true
            val offered = sharedUris.value.mapNotNull { it.path }
            // (A share that just arrived clears them itself, see keepCopies.)
            if (savedInstanceState != null || offered.isEmpty()) Services.appScope.launch(Dispatchers.IO) { sweepIncoming(File(cacheDir, INCOMING), offered) }
        }
        setContent {
            CloudyTheme {
                val user by Services.session.user.collectAsStateWithLifecycle()
                val locked by AppLock.locked.collectAsStateWithLifecycle()
                // The user's own sign-out took the copies along: what is not there any more is not offered.
                LaunchedEffect(user?.id) {
                    val offer = sharedUris.value
                    val there = withContext(Dispatchers.IO) { offer.filter { it.scheme != "file" || File(it.path!!).exists() } }
                    if (sharedUris.value == offer) sharedUris.value = there
                }
                when {
                    user == null || Services.session.token == null -> LoginScreen()
                    locked -> LockScreen()
                    else -> MainScreen(sharedUris, shareArrivals.intValue)
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        if (Services.session.isLoggedIn) AppLock.onStart(this)
        // With the app lock on, the task switcher shows no preview of the content (and screenshots are off below 13).
        val lockOn = AppLock.isEnabled(this)
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(!lockOn)
        else if (lockOn) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putParcelableArrayList("shared", ArrayList(sharedUris.value))
    }

    override fun onStop() {
        super.onStop()
        AppLock.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (handleShare(intent)) shareArrivals.intValue++
    }

    /** Answers whether the intent brought files. */
    private fun handleShare(intent: Intent?): Boolean {
        // Only content:// URIs from other apps: a file:// URI could point at our own private files (the session token).
        val ok = { u: Uri -> u.scheme == ContentResolver.SCHEME_CONTENT && u.authority != "$packageName.files" }
        val uris = when (intent?.action) {
            Intent.ACTION_SEND -> IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.takeIf(ok)?.let { listOf(it) }
            Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.filter(ok)
            else -> null
        }
        if (uris.isNullOrEmpty()) return false
        sharedUris.value = uris
        keepCopies(uris)
        return true
    }

    /**
     * The other app's permission to read what it shared lasts only while this screen lives: when Android ended the
     * app while the user was picking a folder, the upload later failed ("cannot read"). So the files are copied into
     * the app's cache right away, under their own names, and those copies are what is offered and uploaded.
     */
    private fun keepCopies(uris: List<Uri>) {
        val app = applicationContext
        Services.appScope.launch(Dispatchers.IO) {
            val all = File(app.cacheDir, INCOMING)
            all.listFiles()?.forEach { it.deleteRecursively() } // earlier shares: uploaded or dismissed by now
            val dir = File(all, System.currentTimeMillis().toString())
            val copies = uris.mapIndexed { i, uri ->
                runCatching {
                    val name = SafeName.segment(queryName(app, uri).first)
                    val f = File(File(dir, i.toString()).apply { mkdirs() }, name)
                    app.contentResolver.openInputStream(uri)!!.use { input -> f.outputStream().use { input.copyTo(it) } }
                    Uri.fromFile(f)
                }.getOrNull() ?: uri // no room or unreadable: the original, as before
            }
            withContext(Dispatchers.Main) {
                // Only if this share is still the one waiting (not uploaded, dismissed or replaced meanwhile).
                if (sharedUris.value == uris) { sharedUris.value = copies; return@withContext }
                launch(Dispatchers.IO) { dir.deleteRecursively() } // nobody was told of these copies
            }
        }
    }

    companion object {
        /** Copies of shared files waiting to be uploaded (see keepCopies). */
        const val INCOMING = "incoming"
        /** What an earlier run of the app left there was looked through. */
        private var swept = false
    }
}

/** Copies in [all] that none of the [offered] files (their paths) belongs to go: an earlier run of the app left them. */
internal fun sweepIncoming(all: File, offered: List<String>) {
    all.listFiles()?.forEach { dir -> if (offered.none { it.startsWith(dir.path + File.separator) }) dir.deleteRecursively() }
}
