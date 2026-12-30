package io.cloudy.app.ui

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.AnimatedContentTransitionScope.SlideDirection
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.People
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import io.cloudy.app.R
import io.cloudy.app.Services
import io.cloudy.app.data.Live
import io.cloudy.app.data.Office

// Screen changes follow Material's motion: going deeper slides the new screen in from the end while the old one
// moves away toward the start, Back plays the same in reverse (also under the finger with predictive back), and
// switching tabs fades through without any sideways movement, because tabs are neighbours, not steps.
private const val NAV_MS = 300
private val NavEasing = CubicBezierEasing(0.2f, 0f, 0f, 1f) // Material "emphasized"

private typealias NavScope = AnimatedContentTransitionScope<NavBackStackEntry>

// The five tabs' own screens. Each has a route of its own, used nowhere else: "files" is the top-level folder as the
// Files tab, while "files/{id}" is a folder opened from anywhere (also from Home or Shared, on top of that tab). The
// library files what a tab had open under the tab's route when it is left, and a folder opened from Home under the
// same route as the Files tab would be brought back in its place. The app opens on Home.
private const val HOME = "home"
private const val FILES = "files"
private const val PHOTOS = "photos"
private const val SHARED = "shared"
private const val MORE = "more"
private val TAB_ROUTES = setOf(HOME, FILES, PHOTOS, SHARED, MORE)

private fun NavBackStackEntry.isTab(): Boolean = destination.route in TAB_ROUTES

// The screens are see-through over the ground, so the old one has faded out before the new one appears (never both at
// once, also under the finger in a predictive back): the first third of the time is the old one's, the rest the new one's.
private fun NavScope.enter(back: Boolean, tabSwitch: Boolean): EnterTransition =
    if (tabSwitch || (initialState.isTab() && targetState.isTab()))
        fadeIn(tween(210, delayMillis = 90)) + scaleIn(tween(210, delayMillis = 90), initialScale = 0.97f)
    else slideIntoContainer(if (back) SlideDirection.End else SlideDirection.Start, tween(NAV_MS, easing = NavEasing)) { it / 5 } +
        fadeIn(tween(NAV_MS * 2 / 3, delayMillis = NAV_MS / 3))

private fun NavScope.exit(back: Boolean, tabSwitch: Boolean): ExitTransition =
    if (tabSwitch || (initialState.isTab() && targetState.isTab())) fadeOut(tween(90))
    else slideOutOfContainer(if (back) SlideDirection.End else SlideDirection.Start, tween(NAV_MS, easing = NavEasing)) { it / 5 } +
        fadeOut(tween(NAV_MS / 3))

private class Tab(val route: String, val label: Int, val icon: ImageVector)

// Line icons; the current tab is blue on a soft pill, so it reads at a glance and not by colour alone.
private val TABS = listOf(
    Tab(HOME, R.string.tab_home, Icons.Outlined.Home),
    Tab(FILES, R.string.tab_files, Icons.Outlined.Folder),
    Tab(PHOTOS, R.string.tab_photos, Icons.Outlined.Image),
    Tab(SHARED, R.string.tab_shared, Icons.Outlined.People),
    Tab(MORE, R.string.tab_more, Icons.Outlined.MoreHoriz),
)

private val BarShape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp)

/** [shareArrivals] goes up with every share from another app that arrives while the app is open (see below). */
@Composable
fun MainScreen(sharedUris: MutableState<List<Uri>>, shareArrivals: Int) {
    val nav = rememberNavController()
    val rootId = Services.session.user.value?.rootId ?: 0
    // Live updates while the app is visible; office file types once per session.
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner) {
        runCatching { Services.api.me() }.onSuccess { me ->
            // The stored account gets what only /api/me says (whether the server makes thumbnails, storage used): the
            // sign-in answer has none of it, and only Settings asks again.
            val known = Services.session.user.value
            if (known?.id == me.id) Services.session.updateUser(me.copy(rootId = me.rootId.takeIf { r -> r > 0 } ?: known.rootId))
        }
        Office.load(Services.api)
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) { Live.run(Services.api) }
    }
    val entry by nav.currentBackStackEntryAsState()
    val route = entry?.destination?.route
    // On the tabs' first screens and in folders (a folder is a step inside Files, not a separate page); screens
    // opened on top (a file, settings pages, search) have the whole height.
    // The first frame has no entry yet: bar and rail are then as they were before a rotation, and there at a start (without
    // this the first frame, which stays for a moment on a slow start, had no tabs and jumped when they came).
    var lastRoute by rememberSaveable { mutableStateOf(HOME) }
    LaunchedEffect(route) { if (route != null) lastRoute = route }
    val shown = route ?: lastRoute
    val showBar = shown in TAB_ROUTES || shown == "files/{id}"

    // Wide windows (tablets, foldables, desktop) and phones in landscape get a navigation rail at the side: a bottom
    // bar would stretch three buttons across the width and take height that landscape doesn't have.
    // The rail stays while browsing (there is room for it), so tabs can be switched from inside a folder; only the
    // viewer hides it. Each tab keeps its own place: coming back to Files returns to the folder it was left in.
    val useRail = hasRail()
    val showRail = useRail && shown != "preview/{id}"
    // The tab the current screen belongs to: the last tab screen passed on the way here.
    var currentTab by rememberSaveable { mutableStateOf(HOME) }
    val tabSwitch = remember { booleanArrayOf(false) } // the navigation under way was a tap on a tab (read by the transitions)
    // Bar and rail appear without animation on the first frame (start, rotation, unlock); later changes animate.
    var navReady by remember { mutableStateOf(false) }
    LaunchedEffect(entry) {
        val e = entry
        if (e != null) navReady = true
        if (e != null && e.isTab()) currentTab = e.destination.route!!
        kotlinx.coroutines.delay(150)
        tabSwitch[0] = false
    }
    fun select(route: String) {
        // The tab that is already open: back to its first screen.
        if (route == currentTab) { nav.popBackStack(route, inclusive = false); return }
        tabSwitch[0] = true
        currentTab = route
        nav.navigate(route) {
            // Down to Home, the screen the app starts on, by its route; what the tab being left had open is kept for
            // its return.
            popUpTo(HOME) { saveState = true }
            launchSingleTop = true
            restoreState = true
        }
    }
    // System Back on the first screen of another tab goes to Home the way a tap on its tab does, not by popping the
    // screen: popped, the library would still hold what Home had open when it was left (with the rail, a tab can be
    // left from inside a folder) and bring that back at some later tap, and what the tab being left had open would be
    // gone instead of kept. Back on Home leaves the app.
    val backToHome: @Composable () -> Unit = { BackHandler { select(HOME); nav.popBackStack(HOME, inclusive = false) } }
    // A share from another app that arrives while another tab is open brings the Files tab to the front: its folders
    // offer to upload what was shared, the other tabs have nowhere to put it. What the tab being left had open is kept
    // (also an unsaved text), and Files comes back the way it was left. Only arrivals after this screen appeared count
    // (a start with a share is handled below), and after a rotation the share has been seen already.
    var seenArrivals by remember { mutableStateOf(shareArrivals) }
    LaunchedEffect(shareArrivals) {
        if (shareArrivals != seenArrivals) { seenArrivals = shareArrivals; if (currentTab != FILES) select(FILES) }
    }
    // The app opens on Home, which has nowhere to put shared files: a start with a share goes to Files once (not again
    // after a rotation, when the user may have gone back to Home on purpose).
    var startShareSeen by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        if (!startShareSeen) { startShareSeen = true; if (sharedUris.value.isNotEmpty() && currentTab != FILES) select(FILES) }
    }
    // The screens inset themselves (each has its own Scaffold); here only the bar's height is added, and consumed,
    // so nothing below pads for the system navigation bar a second time.
    // Messages show as snackbars while this screen is on view (see Snacks), above the navigation bar; without the
    // bar (a file, a settings page) above the system's own.
    androidx.lifecycle.compose.LifecycleStartEffect(Unit) { Snacks.attached++; onStopOrDispose { Snacks.attached-- } }
    GlassScaffold(above = true, contentWindowInsets = WindowInsets(0, 0, 0, 0), snackbarHost = {
        CloudySnackbarHost(if (showBar && !useRail) Modifier else Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal)))
    }, bottomBar = {
        AnimatedVisibility(showBar && !useRail, enter = if (navReady) expandVertically(tween(NAV_MS, easing = NavEasing)) + fadeIn(tween(NAV_MS)) else EnterTransition.None,
            exit = shrinkVertically(tween(NAV_MS, easing = NavEasing)) + fadeOut(tween(NAV_MS / 2))) {
            // Solid, not see-through: glass over a scrolling list needs blur, which is slow or missing on many phones.
            NavigationBar(Modifier.clip(BarShape).border(1.dp, glass.line, BarShape)) {
                TABS.forEach { t ->
                    val selected = t.route == currentTab
                    NavigationBarItem(selected = selected, icon = { Icon(t.icon, null) },
                        label = { Text(stringResource(t.label), maxLines = 1, style = cappedText(MaterialTheme.typography.labelMedium)) }, onClick = { select(t.route) },
                        colors = NavigationBarItemDefaults.colors(selectedIconColor = MaterialTheme.colorScheme.primary,
                            selectedTextColor = MaterialTheme.colorScheme.primary, indicatorColor = MaterialTheme.colorScheme.secondaryContainer))
                }
            }
        }
    }) { pad ->
        Row(Modifier.padding(pad).consumeWindowInsets(pad)) {
            // The screens stop insetting for the start edge by exactly the width the rail has at this moment, also while it slides.
            // Measured on a box that is always there: once the rail is gone it reports no size, and the viewer kept the last width
            // (its back arrow and the text were then under a camera cutout at that side).
            var railWidth by remember { mutableStateOf(0.dp) }
            val density = LocalDensity.current
            Box(Modifier.onSizeChanged { railWidth = with(density) { it.width.toDp() } }) {
                androidx.compose.animation.AnimatedVisibility(showRail,
                    enter = if (navReady) expandHorizontally(tween(NAV_MS, easing = NavEasing)) + fadeIn(tween(NAV_MS)) else EnterTransition.None,
                    exit = shrinkHorizontally(tween(NAV_MS, easing = NavEasing)) + fadeOut(tween(NAV_MS / 2))) {
                    // A panel of its own at the edge. On a phone on its side the five tabs need the whole height.
                    val short = shortWindow()
                    Box(Modifier.windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Start + WindowInsetsSides.Vertical))
                        .padding(start = 12.dp, top = if (short) 2.dp else 12.dp, bottom = if (short) 2.dp else 12.dp).panel(radius = 24.dp)) {
                        NavigationRail(containerColor = Color.Transparent, windowInsets = WindowInsets(0, 0, 0, 0)) {
                            Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = if (short) 0.dp else 8.dp), horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                // At the top, as on board 14 (they used to sit in the middle of the edge).
                                TABS.forEach { t ->
                                    val selected = t.route == currentTab
                                    NavigationRailItem(selected = selected, icon = { Icon(t.icon, null) },
                                        label = { Text(stringResource(t.label), maxLines = 1, style = cappedText(MaterialTheme.typography.labelMedium)) }, onClick = { select(t.route) },
                                        colors = NavigationRailItemDefaults.colors(selectedIconColor = MaterialTheme.colorScheme.primary,
                                            selectedTextColor = MaterialTheme.colorScheme.primary, indicatorColor = MaterialTheme.colorScheme.secondaryContainer))
                                }
                            }
                        }
                    }
                }
            }
            NavHost(nav, startDestination = HOME, modifier = Modifier.weight(1f).consumeWindowInsets(PaddingValues(start = railWidth)),
                enterTransition = { enter(back = false, tabSwitch[0]) },
                exitTransition = { exit(back = false, tabSwitch[0]) },
                popEnterTransition = { enter(back = true, tabSwitch[0]) },
                popExitTransition = { exit(back = true, tabSwitch[0]) },
                // The system Back button/gesture has its own pair in the library, which defaults to shrinking the screen
                // away (scaleOut to 0.7); without these, only the app bar's arrow played the slide.
                predictivePopEnterTransition = { enter(back = true, tabSwitch[0]) },
                predictivePopExitTransition = { exit(back = true, tabSwitch[0]) },
            ) {
                composable(HOME) { HomeScreen(nav) }
                // The handler comes before the screen, so the screen's own (leaving multi-select) is asked first.
                composable(FILES) { backToHome(); FolderScreen(nav, rootId, sharedUris) }
                composable(PHOTOS) { backToHome(); PhotosScreen(nav) }
                composable(SHARED) { backToHome(); SharedScreen(nav) }
                composable(MORE) { backToHome(); MoreScreen(nav) }
                composable("files/{id}", arguments = listOf(navArgument("id") { type = NavType.LongType })) {
                    FolderScreen(nav, it.arguments!!.getLong("id"), sharedUris)
                }
                composable("preview/{id}", arguments = listOf(navArgument("id") { type = NavType.LongType })) {
                    PreviewScreen(nav, it.arguments!!.getLong("id"))
                }
                composable("offline") { OfflineScreen(nav) }
                composable("search") { SearchScreen(nav) }
                composable("trash") { TrashScreen(nav) }
                composable("favorites") { FavoritesScreen(nav) }
                composable("recent") { RecentScreen(nav) }
                composable("appearance") { AppearanceScreen(nav) }
                composable("server") { ServerScreen(nav) }
                composable("account") { AccountScreen(nav) }
                composable("backup") { BackupScreen(nav) }
                composable("devices") { DevicesScreen(nav) }
                composable("password") { ChangePasswordScreen(nav) }
                composable("about") { AboutScreen(nav) }
                composable("about/whatsnew") { WhatsNewScreen(nav) }
                composable("about/license") { SoftwareLicenseScreen(nav) }
                composable("about/thirdparty") { ThirdPartyLicensesScreen(nav) }
                composable("transfers") { TransfersScreen(nav) }
            }
        }
    }
}
