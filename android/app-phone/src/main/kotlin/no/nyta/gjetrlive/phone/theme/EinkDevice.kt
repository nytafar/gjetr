// Whether this device's screen is e-ink, so the display axis' `auto` resolves to ink from the first start (ADR-0020).
// Android has no e-ink API, no system feature and no display attribute for it, so this is what apps that do it
// use: vendor runtime signals first, then a curated list of Build values. Every rule is specific, because a false
// positive makes the app look broken on a normal phone, and a false negative costs one toggle in Settings.
//
// Pure: the facts come in as plain values and the runtime probes as functions, so it runs in a unit test. The
// Android side that gathers them is EinkProbe.kt.
//
// Sources for the values (cited per entry):
//   KR     KOReader's android-luajit-launcher, app/src/main/java/org/koreader/launcher/device/DeviceInfo.kt at
//          commit e1ae6a9 (MIT; values only, not its code: two of its rules have &&/|| precedence slips).
//          Diff that file against e1ae6a9 now and then; a new device under a generic vendor goes into MODELS.
//   #8482  user test.log dumps in github.com/koreader/koreader/issues/8482
//   XDA    the Bigme HiBreak getprop dump, xdaforums.com/t/bigme-hibreak-root-mediatek-6765.4697830 (page 8)
//   DEB    Bigme debloat lists: github.com/goodgromit/bigme_B6_debloat, the HiBreak Pro gist by muness
//   SPEC   spec sites (gsmchoice, DeviceAtlas, ZOL) giving the Hisense model codes; not seen as Build.MODEL
//   APPS   Olauncher, kolauncher and Trilium probe the Onyx class; Readest and Olauncher match the brand
//          names marked so (facts only; their code is GPL/AGPL and is not used)
package no.nyta.gjetrlive.phone.theme

import java.util.Locale

/** The six Build values a device reports, as Build has them (any may be null or empty). */
data class DeviceFacts(
    val manufacturer: String?,
    val brand: String?,
    val model: String?,
    val device: String?,
    val product: String?,
    val hardware: String?,
) {
    override fun toString(): String = "manufacturer=$manufacturer brand=$brand model=$model device=$device product=$product hardware=$hardware"
}

/**
 * What only the running system can answer. [classExists]: a class is on the boot classpath. [serviceExists]: a
 * system service by that name is there. [packageInstalled]: an app with that package name is installed (on
 * Android 11 and later, only the ones the manifest's `<queries>` names are visible).
 */
class EinkProbes(
    val classExists: (String) -> Boolean = { false },
    val serviceExists: (String) -> Boolean = { false },
    val packageInstalled: (String) -> Boolean = { false },
)

/** The answer, with what decided it (shown in Settings next to the display choice, and logged). */
data class EinkVerdict(val eink: Boolean, val reason: String) {
    companion object {
        val NONE = EinkVerdict(false, "none")
    }
}

object EinkDevice {
    /** Onyx firmware's class on the boot classpath (APPS; older firmware: DeviceController, KR). */
    val ONYX_CLASSES = listOf(
        "android.onyx.ViewUpdateHelper", // APPS (Olauncher, kolauncher, Trilium)
        "android.onyx.hardware.DeviceController", // KR (OnyxSdkLightsController), older Onyx firmware
    )

    /**
     * Rockchip's RK35xx e-ink framework: the class and its `eink` service, both, since LCD builds from the same
     * SDK may carry the class (KR, RK35xxEPDController; Xiaomi Reader, Moaan, Lenovo).
     */
    const val ROCKCHIP_EINK_CLASS = "android.os.EinkManager"
    const val ROCKCHIP_EINK_SERVICE = "eink"

    /**
     * Bigme's XRZ firmware apps (DEB). Bigme reports `alps` and generic MediaTek models (the B1051:
     * `vnd_k6877v1_64_k419`, #8482), so a package is the only signal for most of its line. The manifest's
     * `<queries>` must list each one.
     */
    val BIGME_PACKAGES = listOf("com.xrz.ebook.launcher", "com.xrz.res.service", "com.xrz.ebook")

    /** Manufacturer or brand values seen only on e-ink devices: every device under them is e-ink. */
    val EINK_VENDORS = setOf(
        "onyx", // Boox; Qualcomm Boox report manufacturer qualcomm, brand onyx; rebrands manufacturer onyx (#8482, KR)
        "boeye", // Boyue / Likebook (KR)
        "boyue", // Boyue / Likebook (KR)
        "haoqing", // Meebook (KR, #8482)
        "supernote", // Supernote Nomad, Manta (#8482)
        "rakutenkobo", // Tolino (#8482)
        "tolino", // Tolino Shine 4, Vision 6 (KR)
        "crema", // Crema (KR)
        "hyread", // HyRead (KR)
        "ridi", // Ridi Paper (KR)
        "ridi corporation", // Ridi Paper's manufacturer (KR)
        "storytel", // Storytel Reader 2 (#8482)
        "fidibo", // Fidibook (KR)
        "linfiny", // Linfiny (KR)
        "readmoo", // Mooink Nana (#8482)
        "inkbook", // inkBook Focus Plus (#8482)
        "maccentre", // MacCentre Darwin, an Onyx rebrand (#8482)
        "magicbook", // MagicBook, an Onyx rebrand (#8482)
        "bigme", // APPS (Readest, Olauncher); unverified: no dump shows it, Bigme seen so far reports alps
        "mudita", // Mudita Kompakt; APPS (Readest, Olauncher); unverified: no dump
        "pocketbook", // PocketBook InkPad Eo (Android 11); unverified: no dump
        "dasung", // Dasung Not-eReader, Tablet 103; unverified: no dump
        "meebook", // Meebook's own name; unverified: the dumps show haoqing
        "likebook", // Likebook's own name; unverified: the dumps show boyue/boeye
    )

    /** A rule for a vendor that also sells LCD devices, or a chip or reference vendor: only these models. */
    class Models(val exact: Set<String> = emptySet(), val prefixes: List<String> = emptyList()) {
        fun match(model: String): Boolean = model in exact || prefixes.any { model.startsWith(it) }
    }

    /** Manufacturer or brand value to its e-ink models; the vendor alone is not enough. */
    val MODELS: Map<String, Models> = mapOf(
        // Hisense also sells LCD phones and the A6/A6L (an LCD main screen): exact codes only.
        // Touch Lite hitv205n (#8482); A5 hlte202n, A5 Pro hlte203t, A7 hnr320t, A9 hlte556n (SPEC, unverified as Build.MODEL).
        "hisense" to Models(setOf("hitv205n", "hlte202n", "hlte203t", "hnr320t", "hlte556n")),
        // Bigme HiBreak: alps/alps/HiBreak (XDA). Never alps alone: every MediaTek reference build reports it.
        "alps" to Models(prefixes = listOf("hibreak")),
        "xiaomi" to Models(setOf("xiaomi_reader")), // Xiaomi Reader (KR)
        "rockchip" to Models(
            setOf(
                "inkpalmplus", // Moaan InkPalm Plus (#8482)
                "moaanmix7", "moaanmix7s", // Moaan Mix7, Mix7S (#8482)
                "p78d", "p10d", // OBOOK / Meebook P78 Pro, P10D (#8482)
                "pubook", // Pubu Pubook (KR)
                "ainote", // iFlytek AiNote X1 (KR)
                "focus", // inkBook Focus (#8482)
            ),
        ),
        "allwinner" to Models(
            setOf(
                "epd103", // Moaan W7 (KR)
                "epd106", // Xiaomi Mi Reader (#8482)
                "wave", // MobiScribe Wave (#8482)
                "mooink plus 2c", // Mooink Plus 2C (#8482)
            ),
        ),
        "iflytek" to Models(setOf("iflytek ebook r3")), // iFlytek R3 (#8482)
        "lenovo" to Models(setOf("lenovo sp101fu")), // Lenovo SmartPaper (KR)
        "sony" to Models(setOf("dpt-cp1", "dpt-rp1")), // Sony DPT (KR)
        "hanvon" to Models(setOf("clear7")), // Hanvon Clear7; unverified (a Readest unit test, not a dump)
        // B&N also sold LCD Nook tablets: only the bnrv e-readers (#8482, KR).
        "barnesandnoble" to Models(prefixes = listOf("bnrv")),
        "topjoy" to Models(setOf("e602")), // Topjoy E602 (KR)
        "energysistem" to Models(prefixes = listOf("ereader")), // Energy Sistem eReader (KR)
        "c64p" to Models(setOf("nabukcartauhd")), // Nabuk, a Boyue clone (#8482)
        "okay" to Models(setOf("galileo")), // OKAY Galileo (#8482)
        "chitech" to Models(setOf("tab-executive")), // Musnap Ocean, an iReader Ocean 5 Pro rebrand (#8482)
    )

    /** The board-name token Rockchip and Freescale e-ink builds carry: rk3566_eink, px30_eink, evk_6sl_eink (#8482, KR). */
    const val BOARD_TOKEN = "eink"

    /** Whether a device with these facts is e-ink, and why; the first layer that answers decides. */
    fun detect(facts: DeviceFacts, probes: EinkProbes = EinkProbes()): EinkVerdict {
        // 1. Vendor runtime signals.
        ONYX_CLASSES.firstOrNull(probes.classExists)?.let { return EinkVerdict(true, "class $it") }
        if (probes.classExists(ROCKCHIP_EINK_CLASS) && probes.serviceExists(ROCKCHIP_EINK_SERVICE)) {
            return EinkVerdict(true, "class $ROCKCHIP_EINK_CLASS")
        }
        BIGME_PACKAGES.firstOrNull(probes.packageInstalled)?.let { return EinkVerdict(true, "package $it") }

        val manufacturer = norm(facts.manufacturer)
        val brand = norm(facts.brand)
        val model = norm(facts.model)
        val device = norm(facts.device)
        val product = norm(facts.product)
        val vendors = listOf("manufacturer" to manufacturer, "brand" to brand)

        // 2. Vendors that make only e-ink devices.
        vendors.firstOrNull { (_, v) -> v in EINK_VENDORS }?.let { (field, v) -> return EinkVerdict(true, "$field=$v") }

        // 3. The board name.
        if (BOARD_TOKEN in device) return EinkVerdict(true, "device=$device")
        if (BOARD_TOKEN in product) return EinkVerdict(true, "product=$product")

        // 4. Exact models under vendors that also make other things.
        if (model.isNotEmpty()) {
            vendors.firstOrNull { (_, v) -> MODELS[v]?.match(model) == true }
                ?.let { (field, v) -> return EinkVerdict(true, "$field=$v model=$model") }
        }

        // 5. Nothing else: no refresh rate, no brand substrings.
        return EinkVerdict.NONE
    }

    private fun norm(value: String?): String = value?.trim()?.lowercase(Locale.ROOT).orEmpty()
}
