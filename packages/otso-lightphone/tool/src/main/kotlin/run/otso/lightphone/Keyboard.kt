package run.otso.lightphone

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.changedToDown
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.thelightphone.lp3Keyboard.ui.DarkKeyboardColors
import com.thelightphone.lp3Keyboard.ui.KeyboardOptions
import com.thelightphone.lp3Keyboard.ui.LightKeyboardColors
import com.thelightphone.lp3Keyboard.ui.Lp3Keyboard
import com.thelightphone.lp3Keyboard.ui.Lp3KeyboardCallback
import com.thelightphone.lp3Keyboard.ui.Lp3KeyboardTheme
import com.thelightphone.lp3Keyboard.ui.SpecialKey
import com.thelightphone.lp3Keyboard.ui.hardwareKeyboardInput
import com.thelightphone.lp3Keyboard.ui.layout.EnQwerty
import com.thelightphone.lp3Keyboard.ui.layout.EnShared
import com.thelightphone.lp3Keyboard.ui.layout.Layout
import com.thelightphone.lp3Keyboard.ui.viewmodel.Lp3KeyboardViewModel
import com.thelightphone.sdk.rememberKeyboardOptions
import com.thelightphone.sdk.ui.LightThemeColors
import com.thelightphone.sdk.ui.LightThemeTokens
import com.thelightphone.sdk.ui.lightClickable
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import com.thelightphone.lp3Keyboard.ui.R as KeyboardR

/** One key: what it types ([code]) or does ([special]), and where it is, in dp from the keyboard's top left corner. */
internal data class PlacedKey(
    val code: Int?, val special: SpecialKey?, val label: String?,
    val left: Float, val top: Float, val width: Float, val height: Float,
) {
    /** How far [x] is outside the key, or 0. */
    fun beside(x: Float) = maxOf(left - x, x - (left + width), 0f)

    /** How far a finger at [x], [y] is outside the key. */
    fun outside(x: Float, y: Float) = maxOf(beside(x), top - y, y - (top + height))
}

/** Where the keys go: the same places and sizes as on Light's own keyboard. */
internal object KeyPlan {
    const val HEIGHT = 170f
    /** Where the row with the space bar starts. */
    const val LAST_ROW = 138f
    private const val TOP = 4f
    private const val ROW = 44f
    private const val KEY = 35f
    private const val WIDE = 49f

    /** The keys of [layout] on a screen [width] dp wide, or null for the ones Light's keyboard draws: emoji and accents. */
    fun of(layout: Layout, options: KeyboardOptions, width: Float): List<PlacedKey>? = when (layout) {
        EnQwerty.LowerCaseLayout -> keys("qwertyuiop", "asdfghjkl", "zxcvbnm", SpecialKey.UpCase, null, SpecialKey.Numbers, "123", options, width)
        EnQwerty.UpperCaseLayout, EnQwerty.CapsLockedLayout ->
            keys("QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM", SpecialKey.DownCase, null, SpecialKey.Numbers, "123", options, width)
        EnShared.NumberLayout -> keys("1234567890", "-/:;()$&@\"", ".,?!'", SpecialKey.Symbols, "#+=", SpecialKey.Letters, "ABC", options, width)
        EnShared.SymbolsLayout -> keys("[]{}#%^*+=", "_\\|~<>€£¥", ".,?!'", SpecialKey.Numbers, "123", SpecialKey.Letters, "ABC", options, width)
        else -> null
    }

    private fun keys(
        first: String, second: String, third: String, shift: SpecialKey, shiftLabel: String?, switch: SpecialKey, switchLabel: String,
        options: KeyboardOptions, width: Float,
    ): List<PlacedKey> = buildList {
        fun letters(chars: String, left: Float, top: Float) =
            chars.forEachIndexed { i, char -> add(PlacedKey(char.code, null, char.toString(), left + i * KEY, top, KEY, ROW)) }
        letters(first, (width - first.length * KEY) / 2, TOP)
        letters(second, (width - second.length * KEY) / 2, TOP + ROW)
        // Five marks instead of seven letters stand a little apart from the keys beside them.
        val before = if (third.length == 5) 43f else 0f
        val after = if (third.length == 5) KEY else 0f
        var x = (width - (2 * WIDE + before + third.length * KEY + after)) / 2
        add(PlacedKey(null, shift, shiftLabel, x, TOP + 2 * ROW, WIDE, ROW))
        x += WIDE + before
        letters(third, x, TOP + 2 * ROW)
        x += third.length * KEY + after
        add(PlacedKey(null, SpecialKey.Backspace, null, x, TOP + 2 * ROW, WIDE, ROW))
        // The last row's keys reach down to the edge of the screen.
        x = (width - (WIDE + 160f + 3 * 47f)) / 2
        fun last(key: SpecialKey, label: String?, size: Float, shown: Boolean = true) {
            if (shown) add(PlacedKey(null, key, label, x, LAST_ROW, size, HEIGHT - LAST_ROW))
            x += size
        }
        last(switch, switchLabel, WIDE)
        last(SpecialKey.Emojis, null, 47f, !options.emojis.isNullOrEmpty())
        last(SpecialKey.Space, null, 160f)
        last(SpecialKey.Return, null, 47f, options.displayReturn)
        last(SpecialKey.Voice, null, 47f, options.displayVoice)
    }

    /** The key under a finger at [x], [y]. A touch between two keys, or beside a row, counts for the nearest in that row. */
    fun at(keys: List<PlacedKey>, x: Float, y: Float): PlacedKey? {
        val row = when {
            y >= LAST_ROW -> LAST_ROW
            else -> TOP + ((y - TOP) / ROW).toInt().coerceIn(0, 2) * ROW
        }
        return keys.filter { it.top == row }.minByOrNull { it.beside(x) }
    }
}

/**
 * The fingers on the keyboard and the keys they hold, passed on to Light's keyboard logic ([callback]).
 *
 * Light's own keys each follow their own finger, and all of them are replaced when the keyboard turns from capitals to
 * small letters, so a key pressed before the last one was let go was lost there. Here a key belongs to the finger that
 * pressed it whatever the keyboard shows by then, and pressing a key first types the one still held, so letters come
 * out in the order they were pressed.
 */
internal class KeyPresses<Finger>(private val callback: Lp3KeyboardCallback, private val keyAt: (Float, Float) -> PlacedKey?) {
    private val held = LinkedHashMap<Finger, PlacedKey>()

    fun key(finger: Finger): PlacedKey? = held[finger]

    /** Returns the key pressed, or null for none. */
    fun down(finger: Finger, x: Float, y: Float): PlacedKey? {
        for (other in held.keys.toList()) up(other)
        // Looked up after that: typing a capital turns the keyboard to small letters.
        val key = keyAt(x, y) ?: return null
        held[finger] = key
        if (key.special != null) callback.onSpecialKeyPressed(key.special) else callback.onKeyPressed(key.code!!)
        return key
    }

    /** A finger can slide a little off its key, as thumbs do. Farther than that, a letter isn't typed. */
    fun moved(finger: Finger, x: Float, y: Float) {
        val key = held[finger] ?: return
        if (key.outside(x, y) > SLIDE) cancel(finger)
    }

    fun longPress(finger: Finger) {
        val key = held[finger] ?: return
        if (key.special != null) callback.onSpecialKeyLongPressed(key.special) else callback.onKeyLongPressed(key.code!!)
    }

    fun up(finger: Finger) {
        val key = held.remove(finger) ?: return
        if (key.special != null) callback.onSpecialKeyReleased(key.special) else callback.onKeyReleased(key.code!!)
    }

    /** Gives the key up without typing its letter. The other keys act when let go, as on Light's keyboard. */
    fun cancel(finger: Finger) {
        val key = held.remove(finger) ?: return
        if (key.special != null) callback.onSpecialKeyReleased(key.special) else callback.onKeyCancelled(key.code!!)
    }

    private companion object {
        /** In dp, about one key. */
        const val SLIDE = 35f
    }
}

/**
 * Light's keyboard logic, except that the numbers, symbols and emoji stay up after one is typed at the start of a
 * sentence. There Light's logic, waiting to type a capital, went back to the letters after every digit.
 */
private class SteadyKeys(private val keyboard: Lp3KeyboardViewModel<*>) : Lp3KeyboardCallback by keyboard {
    override fun onKeyReleased(code: Int) {
        val layout = keyboard.layoutFlow.value
        // The text field asks for a capital again once the character is in, if one is due.
        if (layout == EnShared.NumberLayout || layout == EnShared.SymbolsLayout || layout == EnShared.EmojiLayout) keyboard.setCapsMode(false)
        keyboard.onKeyReleased(code)
    }
}

/**
 * The Light keyboard, drawn by the tool: Light's keys, places and logic ([Lp3KeyboardViewModel]), but the keys stay
 * still. In Light's drawing a pressed key jumps up and grows; here it is shaded. It also sits at the bottom of the
 * screen, without the empty strip the SDK keeps under and over it.
 *
 * On its own so that typing, which redraws the text, doesn't redraw it too.
 */
@Composable
internal fun Keyboard(keyboard: Lp3KeyboardViewModel<*>) {
    val layout by keyboard.layoutFlow.collectAsState()
    val options by keyboard.keyboardOptionsFlow.collectAsState()
    val colors = LightThemeTokens.colors
    Box(
        Modifier.fillMaxWidth().height(KeyPlan.HEIGHT.dp).background(colors.background).hardwareKeyboardInput(keyboard),
        contentAlignment = Alignment.TopCenter,
    ) {
        if (KeyPlan.of(layout, options, 0f) != null) return@Box Keys(keyboard, layout, options)
        Lp3KeyboardTheme(if (colors == LightThemeColors.Light) LightKeyboardColors else DarkKeyboardColors) {
            Lp3Keyboard(layout, options.copy(enableKeyAnimation = false), remember(keyboard) { SteadyKeys(keyboard) }, null)
        }
        // Emoji and accents have no key that leads back to the letters.
        Box(
            Modifier.align(Alignment.BottomCenter).size(120.dp, (KeyPlan.HEIGHT - KeyPlan.LAST_ROW).dp)
                .lightClickable { keyboard.onSpecialKeyReleased(SpecialKey.Close) },
            contentAlignment = Alignment.Center,
        ) { Image(painterResource(KeyboardR.drawable.down_lp3), "Close", Modifier.height(12.dp), colorFilter = ColorFilter.tint(colors.content)) }
    }
}

@Composable
private fun Keys(keyboard: Lp3KeyboardViewModel<*>, layout: Layout, options: KeyboardOptions) {
    val pressed = remember { mutableStateMapOf<PointerId, PlacedKey>() }
    val shade = LightThemeTokens.colors.contentSecondary.copy(alpha = 0.35f)
    Box(
        Modifier.fillMaxSize()
            .pointerInput(keyboard) {
                coroutineScope {
                    try { followFingers(keyboard, pressed, this) }
                    // Gone while a key was held, such as for the accents of a held letter: nothing goes on repeating.
                    finally { pressed.clear(); keyboard.cancelHeldKeys() }
                }
            }
            .drawBehind {
                // Follows the setting for Light's own key animation.
                if (options.enableKeyAnimation) for (key in pressed.values) {
                    val height = minOf(key.height, 40f)
                    drawRoundRect(
                        shade, Offset((key.left + 1).dp.toPx(), (key.top + (if (key.top < KeyPlan.LAST_ROW) 2 else 0)).dp.toPx()),
                        Size((key.width - 2).dp.toPx(), (height - 2).dp.toPx()), CornerRadius(6.dp.toPx()),
                    )
                }
            },
    ) {
        BoxWithConstraints(Modifier.fillMaxSize()) {
            val keys = remember(layout, options, maxWidth) { KeyPlan.of(layout, options, maxWidth.value).orEmpty() }
            keys.forEachIndexed { i, placed -> key(i) { KeyFace(placed, locked = layout == EnQwerty.CapsLockedLayout) } }
        }
    }
}

/** Passes every touch on the keyboard to a [KeyPresses], with the long presses, until cancelled. */
private suspend fun PointerInputScope.followFingers(
    keyboard: Lp3KeyboardViewModel<*>, pressed: MutableMap<PointerId, PlacedKey>, scope: CoroutineScope,
) {
    val width = size.width.toDp().value
    val presses = KeyPresses<PointerId>(SteadyKeys(keyboard)) { x, y ->
        KeyPlan.of(keyboard.layoutFlow.value, keyboard.keyboardOptionsFlow.value, width)?.let { KeyPlan.at(it, x, y) }
    }
    var holding: Job? = null
    awaitEachGesture {
        do {
            val event = awaitPointerEvent()
            for (change in event.changes) {
                val x = change.position.x.toDp().value
                val y = change.position.y.toDp().value
                if (change.changedToDown()) {
                    holding?.cancel()
                    val key = presses.down(change.id, x, y)
                    pressed.clear()
                    if (key != null) {
                        pressed[change.id] = key
                        holding = scope.launch { delay(viewConfiguration.longPressTimeoutMillis); presses.longPress(change.id) }
                    }
                } else if (change.changedToUpIgnoreConsumed()) {
                    if (change.isConsumed) presses.cancel(change.id) else presses.up(change.id)
                } else presses.moved(change.id, x, y)
                if (presses.key(change.id) == null && pressed.remove(change.id) != null) holding?.cancel()
                change.consume()
            }
        } while (event.changes.any { it.pressed })
    }
}

/** What is drawn on a key. */
@Composable
private fun KeyFace(key: PlacedKey, locked: Boolean) {
    val colors = LightThemeTokens.colors
    // The last row's keys are taller than they look, so their faces line up at the top.
    val height = if (key.top < KeyPlan.LAST_ROW) key.height else 24f
    val place = Modifier.absoluteOffset(key.left.dp, key.top.dp).size(key.width.dp, height.dp)
    val font = LightThemeTokens.typography.copy.copy(color = colors.content)
    when {
        key.code != null -> Box(place, Alignment.Center) { BasicText(key.label!!, style = font.copy(fontSize = 25.sp, lineHeight = 30.sp)) }
        key.label != null -> Box(place, BiasAlignment(-0.2f, 0.2f)) {
            BasicText(key.label, style = font.copy(fontSize = 16.sp, lineHeight = 20.sp, letterSpacing = 2.sp))
        }
        key.special == SpecialKey.Space -> Box(place.padding(bottom = 6.dp), Alignment.BottomCenter) {
            Box(Modifier.fillMaxWidth().height(2.dp).background(colors.content))
        }
        else -> {
            val (picture, inside) = when (key.special) {
                SpecialKey.UpCase -> KeyboardR.drawable.up_lp3 to Modifier.padding(start = 12.dp, top = 12.dp, end = 20.dp, bottom = 18.dp)
                SpecialKey.DownCase ->
                    if (locked) KeyboardR.drawable.caps_lp3 to Modifier.padding(start = 9.dp, top = 9.dp, end = 13.dp, bottom = 11.dp)
                    else KeyboardR.drawable.down_lp3 to Modifier.padding(start = 12.dp, top = 12.dp, end = 20.dp, bottom = 18.dp)
                SpecialKey.Backspace -> KeyboardR.drawable.back_lp3 to Modifier.padding(start = 18.dp, top = 10.dp, end = 10.dp, bottom = 16.dp)
                SpecialKey.Emojis -> KeyboardR.drawable.smile to Modifier.padding(start = 5.dp, end = 22.5.dp)
                SpecialKey.Return -> KeyboardR.drawable.return_lp3 to Modifier.padding(start = 20.dp, top = 4.dp)
                SpecialKey.Voice -> KeyboardR.drawable.microphone_lp3 to Modifier.padding(start = 12.dp, top = 2.dp, end = 4.dp)
                else -> return
            }
            Box(place) { Image(painterResource(picture), key.special.name, inside.fillMaxSize(), colorFilter = ColorFilter.tint(colors.content)) }
        }
    }
}

/**
 * Follows the person's keyboard settings. On its own for the same reason as [Keyboard]: the SDK asks the keyboard app
 * for them again every time the composable around it redraws, which was every keystroke.
 */
@Composable
internal fun KeyboardSettings(options: MutableStateFlow<KeyboardOptions>, voice: Boolean = true) {
    val system = rememberKeyboardOptions(allowDictationKey = voice)
    LaunchedEffect(system) { system.collect { options.value = forEditor(it, voice) } }
}

/** Swipe typing is off: the embedded keyboard draws the swipe but has nothing to turn it into words. */
internal fun forEditor(options: KeyboardOptions, voice: Boolean = true) = options.copy(displayVoice = voice, swipeEnabled = false)
