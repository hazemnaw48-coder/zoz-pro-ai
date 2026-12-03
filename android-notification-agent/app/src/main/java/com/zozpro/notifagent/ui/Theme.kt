package com.zozpro.notifagent.ui

import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import com.zozpro.notifagent.R

/** Nabd identity: deep navy surfaces, teal primary, amber accent, Cairo typeface. */
object NabdTheme {
    val colors = darkColorScheme(
        primary = Color(0xFF2DD4BF),
        onPrimary = Color(0xFF04211C),
        primaryContainer = Color(0xFF0D9488),
        onPrimaryContainer = Color(0xFFFFFFFF),
        secondary = Color(0xFFFBBF24),
        onSecondary = Color(0xFF241A00),
        background = Color(0xFF0B1220),
        onBackground = Color(0xFFF8FAFC),
        surface = Color(0xFF141E33),
        onSurface = Color(0xFFF8FAFC),
        surfaceVariant = Color(0xFF1B2740),
        onSurfaceVariant = Color(0xFF8CA0BE),
        outline = Color(0xFF273453),
        error = Color(0xFFF87171),
        onError = Color(0xFF1A0505)
    )
    val font = FontFamily(
        Font(R.font.cairo_regular, FontWeight.Normal),
        Font(R.font.cairo_bold, FontWeight.Bold)
    )
    val typography = Typography(defaultFontFamily = font)
}
