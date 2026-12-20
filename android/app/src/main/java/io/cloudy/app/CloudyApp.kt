package io.cloudy.app

import android.app.Application
import android.os.StrictMode
import kotlinx.coroutines.launch
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import io.cloudy.app.data.Api
import io.cloudy.app.data.Offline
import io.cloudy.app.data.Session
import io.cloudy.app.work.Jobs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/** Process-wide singletons. */
object Services {
    lateinit var session: Session
    lateinit var api: Api
    lateinit var offline: Offline
    /** For work that must outlive a screen (e.g. a request that must finish after the screen closes). */
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
}

class CloudyApp : Application(), SingletonImageLoader.Factory {
    override fun onCreate() {
        super.onCreate()
        // Debug builds log any disk or network access on the UI thread (the cause of ANRs in Play's Android vitals).
        if (BuildConfig.DEBUG) StrictMode.setThreadPolicy(StrictMode.ThreadPolicy.Builder().detectDiskReads().detectDiskWrites().detectNetwork().penaltyLog().build())
        Services.session = Session(this)
        Services.api = Api(Services.session)
        Services.offline = Offline(this, Services.api) { Services.session.user.value?.id?.takeIf { it.isNotEmpty() } }
        io.cloudy.app.ui.Appearance.init(this)
        // A rejected token (revoked under Devices on the web, account deleted) signs out, also when only a background
        // job (photo backup, offline sync) is running; set here so it never holds on to an old activity.
        val main = android.os.Handler(mainLooper)
        Services.session.onSignOut = { io.cloudy.app.ui.forgetAccount(); forgetCopies() }
        Services.api.onUnauthorized = { main.post { if (Services.session.token != null) Services.session.signOut() } }
        if (Services.session.isLoggedIn) Jobs.schedule(this) // runs in the background
        // Load the small settings files now, off the UI thread, so screens never wait for the disk on first use.
        Services.appScope.launch(Dispatchers.IO) { listOf("view", "backup", "applock").forEach { getSharedPreferences(it, MODE_PRIVATE).all } }
    }

    /**
     * At sign-out: the pictures, previews and copies of the account's files kept in the cache go too (Coil's caches,
     * the copies handed to other apps, PDF pages, video frames), as on the iPhone. The next person signing in on this
     * phone must not see them.
     */
    private fun forgetCopies() {
        val loader = coil3.SingletonImageLoader.get(this)
        loader.memoryCache?.clear()
        Services.appScope.launch(Dispatchers.IO) {
            loader.diskCache?.clear()
            listOf("open", "pdf", "video-frames", "drafts", MainActivity.INCOMING).forEach { java.io.File(cacheDir, it).deleteRecursively() }
        }
    }

    // Coil uses our authenticated HTTP client so image previews work (Coil 3: through its OkHttp network add-on).
    override fun newImageLoader(context: PlatformContext): ImageLoader =
        ImageLoader.Builder(context)
            .components { add(OkHttpNetworkFetcherFactory(callFactory = { Services.api.http })) }
            .crossfade(true)
            .build()
}
