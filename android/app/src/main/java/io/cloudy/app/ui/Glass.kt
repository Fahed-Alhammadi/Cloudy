package io.cloudy.app.ui

import android.graphics.Bitmap
import android.graphics.BlurMaskFilter
import android.graphics.ColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.Shader
import android.graphics.drawable.Drawable
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.cloudy.app.ui.theme.CloudyTokens as T
import kotlin.math.min
import kotlin.math.roundToInt

// The glass look: a soft field of colour that stays still behind everything (the window's own background, so no screen
// draws it and nothing redraws it while a list scrolls), and see-through panels on it. No blur: it is slow or missing on
// many phones. What opens over content (menus, sheets, dialogs, snackbars) and the bottom bar are solid.

/** The see-through colours of the current theme. */
class Glass(
    val panel: Color, val well: Color, val fill: Color, val selected: Color,
    val rim: Color, val ring: Color, val line: Color, val shadow: ImageBitmap,
)

/** [strong]: the phone asks for more contrast: solid panels with a clear edge. */
internal fun glassOf(dark: Boolean, strong: Boolean): Glass {
    val shadow = panelShadow(if (dark) T.shadowDark else T.shadowLight)
    val outline = if (dark) T.controlBorderDark else T.controlBorderLight
    val pop = if (dark) T.popDark else T.popLight
    return Glass(
        panel = if (strong) pop else if (dark) T.panelDark else T.panelLight,
        well = if (strong) pop else if (dark) T.wellDark else T.wellLight,
        fill = if (dark) T.fillDark else T.fillLight,
        selected = if (dark) T.selectedDark else T.selectedLight,
        rim = if (strong) Color.Transparent else if (dark) T.rimDark else T.rimLight,
        ring = if (strong) outline else if (dark) T.ringDark else T.ringLight,
        line = if (strong) outline else if (dark) T.lineDark else T.lineLight,
        shadow = shadow,
    )
}

val LocalGlass = staticCompositionLocalOf<Glass> { error("CloudyTheme is missing") }

/** The glass colours of the current theme. */
val glass: Glass @Composable get() = LocalGlass.current

// ---------------------------------------------------------------- the ground

/** One soft spot: its centre and radii as parts of the window, its colour, and where it has faded out. */
private class Spot(val x: Float, val y: Float, val rx: Float, val ry: Float, val color: Int, val end: Float)

private val LightSpots = listOf(
    Spot(0.18f, 0.88f, 0.45f, 0.40f, 0x333B82F6, 0.65f), Spot(0.72f, 0.92f, 0.50f, 0.45f, 0x332DD4BF, 0.65f),
    Spot(0.88f, 0.12f, 0.55f, 0.48f, 0x45818CF8, 0.62f), Spot(0.12f, 0.08f, 0.62f, 0.52f, 0x4D38BDF8, 0.65f),
)
private val DarkSpots = listOf(
    Spot(0.16f, 0.88f, 0.46f, 0.42f, 0x382563EB, 0.64f), Spot(0.76f, 0.92f, 0.52f, 0.46f, 0x2E14B8A6, 0.64f),
    Spot(0.88f, 0.10f, 0.56f, 0.50f, 0x426366F1, 0.62f), Spot(0.10f, 0.08f, 0.62f, 0.52f, 0x3D0EA5E9, 0.64f),
)

/**
 * The field of colour, drawn once into a small picture that is stretched over the window: four gradients the size of the
 * screen in every frame would cost a slow phone its smooth scrolling.
 */
class GroundDrawable(private val dark: Boolean) : Drawable() {
    private var picture: Bitmap? = null
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)

    override fun onBoundsChange(bounds: Rect) { picture = null }

    private fun render(): Bitmap {
        val w = (bounds.width() / SCALE).coerceAtLeast(1)
        val h = (bounds.height() / SCALE).coerceAtLeast(1)
        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = android.graphics.Canvas(out)
        canvas.drawColor((if (dark) T.backgroundDark else T.backgroundLight).toArgb())
        val brush = Paint(Paint.DITHER_FLAG)
        for (s in if (dark) DarkSpots else LightSpots) {
            brush.shader = RadialGradient(0f, 0f, 1f, intArrayOf(s.color, s.color and 0xFFFFFF, s.color and 0xFFFFFF), floatArrayOf(0f, s.end, 1f), Shader.TileMode.CLAMP)
                .apply { setLocalMatrix(Matrix().apply { setScale(s.rx * w, s.ry * h); postTranslate(s.x * w, s.y * h) }) }
            canvas.drawRect(0f, 0f, w.toFloat(), h.toFloat(), brush)
        }
        out.setHasAlpha(false) // drawn without blending
        return out
    }

    override fun draw(canvas: android.graphics.Canvas) {
        if (bounds.isEmpty) return
        val p = picture ?: render().also { picture = it }
        canvas.drawBitmap(p, null, bounds, paint)
    }

    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(colorFilter: ColorFilter?) {}
    @Deprecated("Deprecated in Java") override fun getOpacity() = PixelFormat.OPAQUE

    private companion object { const val SCALE = 4 }
}

// ---------------------------------------------------------------- panels

/** The usual corner of a panel. */
val PanelRadius = 22.dp

/** Fields: text fields and the like. */
val FieldShape = RoundedCornerShape(13.dp)

// The panels' soft shadow (18 dp down, blurred 40 dp, 22 dp smaller than the panel) as one small picture, one pixel for
// two dp, whose edges are stretched to any size. Drawn by hand because a see-through surface shows the system's own
// shadow through itself, and Android 8 has no other blur. The panel stands at 12 to 88 across and 4 to 80 down.
private const val SHADOW_PX = 100
private fun panelShadow(color: Color): ImageBitmap {
    val out = Bitmap.createBitmap(SHADOW_PX, SHADOW_PX, Bitmap.Config.ARGB_8888)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        this.color = color.toArgb()
        maskFilter = BlurMaskFilter(16.5f, BlurMaskFilter.Blur.NORMAL) // a sigma of 10
    }
    android.graphics.Canvas(out).drawRect(23f, 24f, 77f, 78f, paint)
    return out.asImageBitmap()
}

/** A piece of the shadow picture ([src], [srcSize]) along one side, where it goes, and whether that is within the panel. */
private class Span(val src: Int, val srcSize: Int, val at: Int, val size: Int, val inside: Boolean)

/**
 * The shadow picture along one side of [length] px, cut where the panel's edges are ([from] and [to] in the picture): what
 * lies before the panel, its start, middle and end, and what lies after it. All shrink together on a small panel. No
 * [start] or [end]: the panel goes on there with the next row.
 */
private fun Density.spans(length: Int, from: Int, to: Int, start: Boolean, end: Boolean): List<Span> {
    val px = 2.dp.toPx()
    val corner = 36 * px
    val k = min(1f, length / (corner * ((if (start) 1 else 0) + (if (end) 1 else 0))))
    val first = if (start) (corner * k).roundToInt() else 0
    val last = if (end) (corner * k).roundToInt().coerceAtMost(length - first) else 0
    val before = (from * px * k).roundToInt()
    return buildList {
        if (start) { add(Span(0, from, -before, before, false)); add(Span(from, 36, 0, first, true)) }
        add(Span(from + 36, to - from - 72, first, length - first - last, true))
        if (end) { add(Span(to - 36, 36, length - last, last, true)); add(Span(to, SHADOW_PX - to, length, ((SHADOW_PX - to) * px * k).roundToInt(), false)) }
    }.filter { it.size > 0 }
}

private fun DrawScope.shadowPiece(shadow: ImageBitmap, x: Span, y: Span) =
    drawImage(shadow, IntOffset(x.src, y.src), IntSize(x.srcSize, y.srcSize), IntOffset(x.at, y.at), IntSize(x.size, y.size))

/**
 * A clear panel behind the content, which is clipped to it: see-through, a bright upper edge, one soft shadow around it
 * (never under it, where it would show through). A long list is one panel made of its rows: the first row has [top], the
 * last [bottom], the ones between neither, and each row brings its own part of the edge and the shadow and the line above it.
 * No [shadow] inside something that would cut it off (a top bar).
 */
@Composable
fun Modifier.panel(top: Boolean = true, bottom: Boolean = true, radius: Dp = PanelRadius, shadow: Boolean = true): Modifier {
    val g = glass
    val drawn = drawWithCache {
        val w = size.width
        val h = size.height
        val edge = 1.dp.toPx()
        val margin = 24.dp.roundToPx()
        if (!top && !bottom) {
            val middle = Span(40, 4, 0, h.roundToInt(), true)
            val left = Span(0, 12, -margin, margin, false)
            val right = Span(SHADOW_PX - 12, 12, w.roundToInt(), margin, false)
            onDrawBehind {
                shadowPiece(g.shadow, left, middle)
                shadowPiece(g.shadow, right, middle)
                drawRect(g.panel)
                drawRect(g.ring, Offset(-edge / 2, 0f), Size(edge, h))
                drawRect(g.ring, Offset(w - edge / 2, 0f), Size(edge, h))
                drawRect(g.line, size = Size(w, edge))
            }
        } else {
            val r = min(radius.toPx(), min(w, h) / 2)
            // Open where the next row goes on, so its edge is not drawn there; filling closes it.
            val shape = Path().apply {
                fun corner(x: Float, y: Float, start: Float) = arcTo(androidx.compose.ui.geometry.Rect(x, y, x + 2 * r, y + 2 * r), start, 90f, false)
                if (top) { moveTo(0f, if (bottom) h - r else h); lineTo(0f, r); corner(0f, 0f, 180f); lineTo(w - r, 0f); corner(w - 2 * r, 0f, 270f) }
                else moveTo(w, 0f)
                if (bottom) { lineTo(w, h - r); corner(w - 2 * r, h - 2 * r, 0f); lineTo(r, h); corner(0f, h - 2 * r, 90f); if (top) close() else lineTo(0f, 0f) }
                else lineTo(w, h)
            }
            val xs = spans(w.roundToInt(), 12, 88, true, true)
            val ys = spans(h.roundToInt(), 4, 80, top, bottom)
            val rim = Brush.verticalGradient(listOf(g.rim, g.rim.copy(alpha = 0f)), 0f, r.coerceAtLeast(1f))
            onDrawBehind {
                if (shadow) {
                    // Around the panel, and in the corners it leaves free. The first without a clip: on Android 8 one ends
                    // at the row's own bounds, and the shadow was cut off there.
                    for (y in ys) for (x in xs) if (!x.inside || !y.inside) shadowPiece(g.shadow, x, y)
                    clipPath(shape, ClipOp.Difference) { for (y in ys) for (x in xs) if (x.inside && y.inside) shadowPiece(g.shadow, x, y) }
                }
                drawPath(shape, g.panel)
                drawPath(shape, g.ring, style = Stroke(edge))
                if (top) drawPath(shape, rim, style = Stroke(edge)) else drawRect(g.line, size = Size(w, edge))
            }
        }
    }
    if (!top && !bottom) return drawn
    val t = if (top) radius else 0.dp
    val b = if (bottom) radius else 0.dp
    return drawn.clip(RoundedCornerShape(t, t, b, b))
}

/** A panel with rows in it, like one section of Android's Settings; [HorizontalDivider][androidx.compose.material3.HorizontalDivider] goes between the rows. */
@Composable
fun PanelGroup(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp).fillMaxWidth().panel().then(modifier), content = content)

/**
 * A row of files or the like on a panel: [leading], the name and a line under it, and buttons at the end. [modifier] has
 * the row's part of the panel ([panel]) and its click. TalkBack reads it as one, the buttons on their own.
 */
@Composable
fun PanelRow(modifier: Modifier, leading: @Composable () -> Unit, title: @Composable () -> Unit, detail: @Composable () -> Unit, trailing: @Composable () -> Unit = {}) =
    Row(modifier.semantics(mergeDescendants = true) {}.fillMaxWidth().heightIn(min = 64.dp).padding(start = 14.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        leading()
        Column(Modifier.weight(1f).padding(start = 14.dp, end = 4.dp)) {
            ProvideTextStyle(MaterialTheme.typography.bodyLarge, title)
            CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurfaceVariant) {
                ProvideTextStyle(MaterialTheme.typography.bodyMedium, detail)
            }
        }
        trailing()
    }

// ---------------------------------------------------------------- screens, bars, buttons, fields

/** The height of the system's navigation bar where a list runs on under it: added to the end of what scrolls. */
val LocalEndSpace = compositionLocalOf { 0.dp }

/**
 * A screen: Material's Scaffold, see-through over the ground. What scrolls goes on under the system's navigation bar (a
 * panel cut off above it would show) and ends with [LocalEndSpace]; not with [above], for what must stay clear of the bar.
 */
@Composable
fun GlassScaffold(
    topBar: @Composable () -> Unit = {}, bottomBar: @Composable () -> Unit = {}, snackbarHost: @Composable () -> Unit = {},
    floatingActionButton: @Composable () -> Unit = {}, contentWindowInsets: WindowInsets = barsAndCutout(),
    above: Boolean = false, content: @Composable (PaddingValues) -> Unit,
) = Scaffold(topBar = topBar, bottomBar = bottomBar, snackbarHost = snackbarHost, floatingActionButton = floatingActionButton,
    containerColor = Color.Transparent, contentColor = MaterialTheme.colorScheme.onBackground, contentWindowInsets = contentWindowInsets) { pad ->
    if (above) content(pad)
    else CompositionLocalProvider(LocalEndSpace provides pad.calculateBottomPadding()) { content(remember(pad) { OpenEnd(pad) }) }
}

/**
 * [pad] without its bottom. It asks [pad] when the screen is laid out and is not a copy: at a start the size of the system
 * bars comes after the first composition, and a copied top was one frame late (what is on Home stood under the search bar).
 */
private class OpenEnd(private val pad: PaddingValues) : PaddingValues {
    override fun calculateLeftPadding(layoutDirection: LayoutDirection) = pad.calculateLeftPadding(layoutDirection)
    override fun calculateTopPadding() = pad.calculateTopPadding()
    override fun calculateRightPadding(layoutDirection: LayoutDirection) = pad.calculateRightPadding(layoutDirection)
    override fun calculateBottomPadding() = 0.dp
}

/** The system bars and a camera cutout: on a phone on its side the cutout is at an edge the bars leave free. */
@Composable
fun barsAndCutout(): WindowInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout)

/** For a row of its own under a screen's bar: the bar keeps clear of the sides by itself, a row beside it in the same slot does not. */
@Composable
fun Modifier.clearSides(): Modifier = windowInsetsPadding(barsAndCutout().only(WindowInsetsSides.Horizontal))

/** The bar of a screen, see-through over the ground. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GlassTopBar(title: @Composable () -> Unit, navigationIcon: @Composable () -> Unit = {}, actions: @Composable RowScope.() -> Unit = {}) =
    TopAppBar(title = title, navigationIcon = navigationIcon, actions = actions,
        windowInsets = barsAndCutout().only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top),
        colors = TopAppBarDefaults.topAppBarColors(containerColor = Color.Transparent, scrolledContainerColor = Color.Transparent))

/** The blue of filled buttons and the + button, a little lighter at the top (white on it is 4.5:1 where the text is). */
val PrimaryBrush = Brush.verticalGradient(0f to T.primaryButtonTop, 0.6f to T.primaryButton)

/** The main button of a screen or a form: a blue pill with white text in both themes. */
@Composable
fun PrimaryButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
                  contentPadding: PaddingValues = ButtonDefaults.ContentPadding, content: @Composable RowScope.() -> Unit) {
    val ink = MaterialTheme.colorScheme.onSurface
    CompositionLocalProvider(LocalContentColor provides if (enabled) Color.White else ink.copy(alpha = 0.5f)) {
        ProvideTextStyle(MaterialTheme.typography.labelLarge) {
            Row(modifier.minimumInteractiveComponentSize().clip(CircleShape)
                .then(if (enabled) Modifier.background(PrimaryBrush) else Modifier.background(ink.copy(alpha = 0.12f)))
                .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
                .defaultMinSize(ButtonDefaults.MinWidth, ButtonDefaults.MinHeight).padding(contentPadding),
                horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically, content = content)
        }
    }
}

/** A menu: solid, with a fine edge that keeps it apart from the panel under it. */
@Composable
fun GlassMenu(open: Boolean, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) =
    DropdownMenu(open, onDismiss, shape = RoundedCornerShape(16.dp), border = BorderStroke(1.dp, glass.line), content = content)

/** A filter to choose: a pill, clear with an outline, or blue with a tick when chosen. */
@Composable
fun GlassChip(selected: Boolean, label: String, tick: Boolean = false, onClick: () -> Unit) =
    FilterChip(selected, onClick, label = { Text(label, maxLines = 1) },
        leadingIcon = if (tick && selected) ({ Icon(Icons.Outlined.Check, null, Modifier.size(18.dp)) }) else null,
        colors = FilterChipDefaults.filterChipColors(containerColor = glass.panel),
        border = FilterChipDefaults.filterChipBorder(true, selected, borderColor = MaterialTheme.colorScheme.outline,
            selectedBorderColor = MaterialTheme.colorScheme.primary, selectedBorderWidth = 1.dp))

/** Text fields: a clear well inside their outline. */
@Composable
fun fieldColors(): TextFieldColors = glass.well.let { well ->
    OutlinedTextFieldDefaults.colors(focusedContainerColor = well, unfocusedContainerColor = well, disabledContainerColor = Color.Transparent, errorContainerColor = well)
}
