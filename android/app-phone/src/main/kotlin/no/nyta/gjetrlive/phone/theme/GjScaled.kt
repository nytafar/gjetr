// The density's and the shape's values that apply (LocalGjScale, ADR-0016), by the names GjTokens has for the
// standard density and the soft shape: `GjScaled.space4` where `GjTokens.space4` was, read in a composable.
package no.nyta.gjetrlive.phone.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit

object GjScaled {
    private val d: GjDensity @Composable @ReadOnlyComposable get() = LocalGjScale.current.density
    private val s: GjShape @Composable @ReadOnlyComposable get() = LocalGjScale.current.shape

    val space1: Dp @Composable @ReadOnlyComposable get() = d.space1
    val space2: Dp @Composable @ReadOnlyComposable get() = d.space2
    val space3: Dp @Composable @ReadOnlyComposable get() = d.space3
    val space4: Dp @Composable @ReadOnlyComposable get() = d.space4
    val space5: Dp @Composable @ReadOnlyComposable get() = d.space5
    val space6: Dp @Composable @ReadOnlyComposable get() = d.space6
    val space7: Dp @Composable @ReadOnlyComposable get() = d.space7
    val space8: Dp @Composable @ReadOnlyComposable get() = d.space8
    val text2xs: TextUnit @Composable @ReadOnlyComposable get() = d.text2xs
    val textXs: TextUnit @Composable @ReadOnlyComposable get() = d.textXs
    val textSm: TextUnit @Composable @ReadOnlyComposable get() = d.textSm
    val textBase: TextUnit @Composable @ReadOnlyComposable get() = d.textBase
    val textLg: TextUnit @Composable @ReadOnlyComposable get() = d.textLg
    val textXl: TextUnit @Composable @ReadOnlyComposable get() = d.textXl
    val bar: Dp @Composable @ReadOnlyComposable get() = d.bar
    val strip: Dp @Composable @ReadOnlyComposable get() = d.strip
    val avatar: Dp @Composable @ReadOnlyComposable get() = d.avatar
    val avatarS: Dp @Composable @ReadOnlyComposable get() = d.avatarS
    val icon: Dp @Composable @ReadOnlyComposable get() = d.icon
    val rowRoomy: Dp @Composable @ReadOnlyComposable get() = d.rowRoomy
    val rowTight: Dp @Composable @ReadOnlyComposable get() = d.rowTight
    val radiusXs: Dp @Composable @ReadOnlyComposable get() = s.radiusXs
    val radiusS: Dp @Composable @ReadOnlyComposable get() = s.radiusS
    val radiusM: Dp @Composable @ReadOnlyComposable get() = s.radiusM
    val radiusL: Dp @Composable @ReadOnlyComposable get() = s.radiusL
    val radiusXl: Dp @Composable @ReadOnlyComposable get() = s.radiusXl
    val radiusPill: Dp @Composable @ReadOnlyComposable get() = s.radiusPill

    /** What is pressed; Material's own buttons are capsules unless given this. */
    val pill: Shape @Composable @ReadOnlyComposable get() = RoundedCornerShape(s.radiusPill)
}
