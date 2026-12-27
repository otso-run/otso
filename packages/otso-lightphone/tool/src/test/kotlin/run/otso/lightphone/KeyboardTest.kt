package run.otso.lightphone

import com.thelightphone.lp3Keyboard.ui.KeyboardOptions
import com.thelightphone.lp3Keyboard.ui.Lp3KeyboardCallback
import com.thelightphone.lp3Keyboard.ui.SpecialKey
import com.thelightphone.lp3Keyboard.ui.layout.EnQwerty
import com.thelightphone.lp3Keyboard.ui.layout.EnShared
import com.thelightphone.lp3Keyboard.ui.layout.Layout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class KeyboardTest {
    private val options = KeyboardOptions(listOf(0x1F600), displayReturn = true, displayVoice = true, enableKeyAnimation = true, swipeEnabled = false)
    private fun plan(layout: Layout) = KeyPlan.of(layout, options, 360f)!!

    /** Types like Light's logic does: a letter when it is let go, and small letters after a capital. */
    private inner class Phone : Lp3KeyboardCallback {
        var layout: Layout = EnQwerty.UpperCaseLayout
        var typed = ""
        val keys = KeyPresses<Int>(this) { x, y -> KeyPlan.at(plan(layout), x, y) }
        fun find(label: Char) = plan(layout).first { it.code == label.code }
        fun press(finger: Int, label: Char) = find(label).let { keys.down(finger, it.left + it.width / 2, it.top + it.height / 2) }
        override fun onKeyPressed(code: Int) = Unit
        override fun onKeyReleased(code: Int) { typed += code.toChar(); layout = EnQwerty.LowerCaseLayout }
        override fun onKeyCancelled(code: Int) = Unit
        override fun onSpecialKeyPressed(key: SpecialKey) { if (key == SpecialKey.Space) typed += ' ' }
        override fun onSpecialKeyReleased(key: SpecialKey) { if (key == SpecialKey.Backspace) typed = typed.dropLast(1) }
        override fun onKeyLongPressed(code: Int) = Unit
        override fun onSpecialKeyLongPressed(key: SpecialKey) = Unit
        override fun onSubmitWord(word: CharSequence) = Unit
    }

    @Test fun aKeyPressedBeforeTheCapitalIsLetGoIsTypedSmall() {
        val phone = Phone()
        phone.press(0, 'T')
        phone.press(1, 'H')
        phone.keys.up(0)
        phone.keys.up(1)
        assertEquals("Th", phone.typed)
    }

    @Test fun lettersComeOutInTheOrderTheyWerePressed() {
        val phone = Phone().apply { layout = EnQwerty.LowerCaseLayout }
        phone.press(0, 'a')
        phone.press(1, 'b')
        phone.keys.up(1)
        phone.keys.up(0)
        assertEquals("ab", phone.typed)
    }

    @Test fun aLetterIsTypedBeforeTheSpaceThatFollowsIt() {
        val phone = Phone()
        phone.press(0, 'I')
        phone.keys.down(1, 180f, 150f)
        phone.keys.up(0)
        phone.keys.up(1)
        assertEquals("I ", phone.typed)
    }

    @Test fun aSmallSlideTypesTheLetterAndALongOneDoesNot() {
        val phone = Phone().apply { layout = EnQwerty.LowerCaseLayout }
        val k = phone.find('k')
        phone.press(0, 'k')
        phone.keys.moved(0, k.left - 30f, k.top)
        phone.keys.up(0)
        phone.press(0, 'k')
        phone.keys.moved(0, k.left - 60f, k.top)
        phone.keys.up(0)
        assertEquals("k", phone.typed)
    }

    @Test fun everyTouchOnTheKeyboardFindsAKey() {
        for (layout in listOf(EnQwerty.LowerCaseLayout, EnQwerty.CapsLockedLayout, EnShared.NumberLayout, EnShared.SymbolsLayout)) {
            val keys = plan(layout)
            for (x in 0..360 step 5) for (y in 0..170 step 5) assertTrue(KeyPlan.at(keys, x.toFloat(), y.toFloat()) != null)
            for (key in keys) {
                assertEquals(key, KeyPlan.at(keys, key.left + key.width / 2, key.top + key.height / 2))
                assertTrue("$key", key.left >= 0 && key.left + key.width <= 360 && key.top + key.height <= KeyPlan.HEIGHT)
            }
        }
        // Beside the shorter second row, the nearest letter.
        assertEquals('a'.code, KeyPlan.at(plan(EnQwerty.LowerCaseLayout), 2f, 60f)!!.code)
    }

    @Test fun emojiAreLeftToLightsKeyboard() = assertNull(KeyPlan.of(EnShared.EmojiLayout, options, 360f))
}
