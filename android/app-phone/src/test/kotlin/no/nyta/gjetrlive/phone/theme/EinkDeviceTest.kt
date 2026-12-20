package no.nyta.gjetrlive.phone.theme

import org.junit.Assert.assertEquals
import org.junit.Test

/** ADR-0020: which devices get the ink display on `auto`, from real Build values (sources in EinkDevice.kt). */
class EinkDeviceTest {
    private fun facts(manufacturer: String?, brand: String?, model: String?, device: String? = null, product: String? = null, hardware: String? = null) =
        DeviceFacts(manufacturer, brand, model, device, product, hardware)

    private val none = EinkProbes()
    private fun classes(vararg names: String) = EinkProbes(classExists = { it in names })

    private fun assertEink(reason: String, facts: DeviceFacts, probes: EinkProbes = none) =
        assertEquals(facts.toString(), EinkVerdict(true, reason), EinkDevice.detect(facts, probes))

    private fun assertScreen(facts: DeviceFacts, probes: EinkProbes = none) =
        assertEquals(facts.toString(), EinkVerdict.NONE, EinkDevice.detect(facts, probes))

    @Test
    fun `Boox by manufacturer or brand, including the Qualcomm ones and the rebrands`() {
        assertEink("brand=onyx", facts("qualcomm", "onyx", "noteair3c", "noteair3c", "noteair3c", "qcom"))
        assertEink("brand=onyx", facts("qualcomm", "onyx", "gocolor7_2", "gocolor7_2", "gocolor7_2", "qcom"))
        assertEink("manufacturer=onyx", facts("ONYX", "Onyx", "Poke2Color", "Poke2Color", "Poke2Color"))
        assertEink("manufacturer=onyx", facts("onyx", "onyx", "notes", "notes", "notes", "rk30board"))
        assertEink("manufacturer=onyx", facts("onyx", "maccentre", "mc_c68pctm", hardware = "rk30board"))
        assertEink("manufacturer=onyx", facts("onyx", "magicbook", "rk30sdk"))
    }

    @Test
    fun `a vendor runtime signal comes first`() {
        val qualcommBoox = facts("qualcomm", "onyx", "note5", "note5", "note5", "qcom")
        assertEink("class android.onyx.ViewUpdateHelper", qualcommBoox, classes("android.onyx.ViewUpdateHelper"))
        assertEink("brand=onyx", qualcommBoox)
        assertEink("class android.onyx.hardware.DeviceController", facts(null, null, null), classes("android.onyx.hardware.DeviceController"))
    }

    @Test
    fun `Rockchip's EinkManager counts only with its service`() {
        val board = facts("rockchip", "rockchip", "rk3566", "rk3566_r", "rk3566_r", "rk30board")
        assertEink(
            "class android.os.EinkManager",
            board,
            EinkProbes(classExists = { it == "android.os.EinkManager" }, serviceExists = { it == "eink" }),
        )
        // An LCD tablet from the same SDK with the class but no service.
        assertScreen(board, classes("android.os.EinkManager"))
        assertScreen(board, EinkProbes(serviceExists = { true }))
    }

    @Test
    fun `Bigme by its HiBreak model or an XRZ package, never by alps alone`() {
        assertEink("manufacturer=alps model=hibreak", facts("alps", "alps", "HiBreak", "k65v1_64_bsp", "full_k65v1_64_bsp"))
        val b1051 = facts("alps", "alps", "vnd_k6877v1_64_k419", "vnd_k6877v1_64_k419", "vnd_k6877v1_64_k419", "mt6877")
        assertScreen(b1051)
        assertEink("package com.xrz.ebook", b1051, EinkProbes(packageInstalled = { it == "com.xrz.ebook" }))
    }

    @Test
    fun `e-reader vendors, board names and allowlisted models`() {
        assertEink("manufacturer=hisense model=hitv205n", facts("hisense", "hisense", "hitv205n", "hitv205n", "hitv205n", "qcom"))
        assertEink("manufacturer=supernote", facts("supernote", "supernote", "supernote nomad", "supernote", "supernote", "rk30board"))
        assertEink("manufacturer=haoqing", facts("haoqing", "haoqing", "m6c", "m6c", "rk3566_eink", "rk30board"))
        assertEink("brand=rakutenkobo", facts("rakuten kobo inc.", "rakutenkobo", "tolino", "ntx_6sl", "ntx_6sl", "e80k00"))
        assertEink("device=rk3566_eink", facts("rockchip", "rockchip", "inkpalmplus", "rk3566_eink", "moaan", "rk30board"))
        assertEink("device=rk3566_eink", facts("xiaomi", "xiaomi", "xiaomi_reader", "rk3566_eink", null, "rk30board"))
        assertEink("product=evk_6sl_eink", facts(null, "freescale", null, null, "evk_6sl_eink"))
        assertEink("manufacturer=rockchip model=p78d", facts("rockchip", "rockchip", "p78d", "rk3566_78d", "rk3566_78d", "rk30board"))
        assertEink("brand=allwinner model=epd103", facts(null, "allwinner", "epd103", "virgo-perf1", null, "sun8iw15p1"))
        assertEink("brand=allwinner model=mooink plus 2c", facts("unknown", "allwinner", "mooink plus 2c", "e70p54_android_cfa", null, "sun8iw15p1"))
        assertEink("manufacturer=barnesandnoble model=bnrv1000", facts("barnesandnoble", "nook", "bnrv1000", "e60p54_android_lowres", null, "sun8iw15p1"))
        assertEink("manufacturer=iflytek model=iflytek ebook r3", facts("iflytek", "iflytek", "iflytek ebook r3", "xf-r3"))
    }

    @Test
    fun `normal phones and tablets stay on screen`() {
        assertScreen(facts("samsung", "samsung", "SM-S906B", "g0q", "g0qxeea", "qcom"))
        assertScreen(facts("Google", "google", "Pixel 8", "shiba", "shiba", "shiba"))
        assertScreen(facts("alps", "alps", "k62v1_64_bsp", "k62v1_64_bsp", "full_k62v1_64_bsp", "mt6762"))
        assertScreen(facts("Xiaomi", "Redmi", "2201116SG", "veux", "veux_global", "qcom"))
        assertScreen(facts("rockchip", "rockchip", "rk3566_r", "rk3566_r", "rk3566_r", "rk30board"))
        // Hisense LCD phones, a dual-screen phone with an AMOLED main screen, Kindle Fire, B&N's LCD tablets.
        assertScreen(facts("hisense", "hisense", "hlte226e", "hlte226e", "hlte226e", "mt6762"))
        assertScreen(facts("qualcomm yotadevices", "yota", "yota 3+"))
        assertScreen(facts("Amazon", "Amazon", "KFTRWI", "trona", "trona", "mt8183"))
        assertScreen(facts("barnesandnoble", "nook", "bntv600", "hummingbird"))
        // Words a substring rule would catch: Huawei nova, Galaxy A9, an emulator's unknown brand.
        assertScreen(facts("HUAWEI", "HUAWEI", "nova 5T", "HWYAL", "YAL-L21"))
        assertScreen(facts("samsung", "samsung", "SM-A920F", "a9y18qlte", "a9y18qltexx", "qcom"))
        assertScreen(facts("unknown", "unknown", "sdk_gphone64_x86_64", "emu64xa", "sdk_gphone64_x86_64", "ranchu"))
        assertScreen(facts(null, null, null))
        assertScreen(facts("", "", ""))
    }
}
