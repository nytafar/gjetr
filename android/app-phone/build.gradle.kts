// :app-phone: Compose UI, CallService, TelecomCallSurface, pairing (design 02, 4.8 and K3).
import java.io.File
import java.util.Properties
import javax.inject.Inject
import org.gradle.process.ExecOperations

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

/**
 * The web UI (apps/ui) the hybrid preview loads (design 07, F0), built into the APK's assets under ui/.
 * Needs Node on PATH, `npm ci` at the repo root, and the plugin: the submodule vendor/obsidian-herdr, or
 * GJETR_PLUGIN pointing at a local checkout. Any of them missing fails the build with what to do.
 */
abstract class BuildHybridUi : DefaultTask() {
    @get:Inject abstract val exec: ExecOperations

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sources: ConfigurableFileCollection

    /** GJETR_PLUGIN, or empty for the submodule. */
    @get:Input abstract val plugin: Property<String>

    @get:Internal abstract val repoRoot: DirectoryProperty

    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun build() {
        val root = repoRoot.get().asFile
        val out = outputDir.get().asFile.resolve("ui")
        val result = try {
            exec.exec {
                workingDir = root
                commandLine("node", "apps/ui/build.mjs", "--app", "--out", out.absolutePath)
                if (plugin.get().isNotEmpty()) environment("GJETR_PLUGIN", plugin.get())
                isIgnoreExitValue = true
            }
        } catch (e: Exception) {
            throw GradleException(
                "The hybrid preview's web UI (apps/ui) is built with Node (>= 24), and `node` could not be started. " +
                    "Install Node, run `npm ci` in ${root.absolutePath}, and build again.",
                e,
            )
        }
        if (result.exitValue != 0) {
            throw GradleException("Building apps/ui failed (exit ${result.exitValue}); its output above says why.")
        }
    }
}


/**
 * The design tokens and icons for the Compose chrome (design 07 §1, F3a; ADR-0016): apps/ui/gen-kotlin.mjs reads
 * packages/theme (every theme's palettes, the density and shape tables), apps/ui/src/styles/tokens.css (and
 * Lucide) and writes GjTokens.kt and GjIcons.kt into the generated
 * sources. Needs Node and `npm ci` at the repo root, as BuildHybridUi does.
 */
abstract class GenerateGjTokens : DefaultTask() {
    @get:Inject abstract val exec: ExecOperations

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sources: ConfigurableFileCollection

    @get:Internal abstract val repoRoot: DirectoryProperty

    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun generate() {
        val root = repoRoot.get().asFile
        val out = outputDir.get().asFile
        out.deleteRecursively()
        val result = try {
            exec.exec {
                workingDir = root
                commandLine("node", "apps/ui/gen-kotlin.mjs", "--out", out.absolutePath)
                isIgnoreExitValue = true
            }
        } catch (e: Exception) {
            throw GradleException("The Compose tokens are generated with Node (>= 24) from apps/ui, and `node` could not be started. Install Node, run `npm ci` in ${root.absolutePath}, and build again.", e)
        }
        if (result.exitValue != 0) throw GradleException("apps/ui/gen-kotlin.mjs failed (exit ${result.exitValue}); its output above says why.")
    }
}

val hybridRepoRoot: File = rootProject.projectDir.parentFile
val hybridPlugin: String = providers.environmentVariable("GJETR_PLUGIN").orElse("").get()
val hybridPluginDir: File = if (hybridPlugin.isNotEmpty()) {
    File(hybridPlugin.replaceFirst(Regex("^~(?=/|$)"), System.getProperty("user.home")))
} else {
    hybridRepoRoot.resolve("vendor/obsidian-herdr")
}

// Sideload signing, as in livesync-native: a properties file outside the repo (storeFile,
// storePassword, keyAlias, keyPassword). The watch app uses the same key and applicationId, which
// the Wearable Data Layer requires.
val signingFile = (findProperty("gjetr.signing") as String?)
    ?: System.getenv("GJETR_SIGNING")
    ?: listOf("gjetr-android", "gjetr-live-android") // the folder's name before the rename still works
        .map { "${System.getProperty("user.home")}/.config/$it/sideload.properties" }
        .let { paths -> paths.firstOrNull { File(it).exists() } ?: paths.first() }
val signingProps = Properties().apply {
    val f = file(signingFile)
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "no.nyta.gjetrlive.phone"
    compileSdk {
        version = release(37) { minorApiLevel = 1 }
    }

    defaultConfig {
        // The Kotlin packages and namespace keep no.nyta.gjetrlive: only the installed id moved (0.4.1).
        applicationId = "no.kaupang.gjetr"
        // Android 9 and up, one APK for every phone and e-ink reader (ADR-0020): what needs a newer Android sits
        // behind Build.VERSION checks, which lint enforces. The watch app stays at 30.
        minSdk = 28
        targetSdk = 35
        versionCode = (findProperty("gjetr.versionCode") as String?)?.toInt() ?: 1
        versionName = (findProperty("gjetr.versionName") as String?) ?: "0.1.0-dev"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (signingProps.getProperty("storeFile") != null) {
            create("sideload") {
                storeFile = file(signingProps.getProperty("storeFile"))
                storePassword = signingProps.getProperty("storePassword")
                keyAlias = signingProps.getProperty("keyAlias")
                keyPassword = signingProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("sideload")
        }
        debug {
            // -Pgjetr.debugSuffix=.render: a debug build under its own id, so the render test (androidTest) can
            // be installed beside a release build without replacing it.
            (findProperty("gjetr.debugSuffix") as String?)?.let { applicationIdSuffix = it }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    lint {
        abortOnError = true
        warningsAsErrors = false
        lintConfig = rootProject.file("lint.xml")
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

// The native view's bridge (design 07, F2) is checked against fixtures/bridge, and the frame's layout policy
// (#10) against fixtures/frame, and the pages' theme address against fixtures/theme; the pages' tests share them.
val bridgeFixtures = rootDir.resolve("../fixtures/bridge")
val frameFixtures = rootDir.resolve("../fixtures/frame")
val themeFixtures = rootDir.resolve("../fixtures/theme")
tasks.withType<Test>().configureEach {
    systemProperty("gjetr.themeFixtures", themeFixtures.absolutePath)
    inputs.dir(themeFixtures).withPropertyName("themeFixtures")
    systemProperty("gjetr.bridgeFixtures", bridgeFixtures.absolutePath)
    inputs.dir(bridgeFixtures).withPropertyName("bridgeFixtures")
    systemProperty("gjetr.frameFixtures", frameFixtures.absolutePath)
    inputs.dir(frameFixtures).withPropertyName("frameFixtures")
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

androidComponents {
    onVariants { variant ->
        val task = tasks.register<BuildHybridUi>("buildHybridUi" + variant.name.replaceFirstChar { it.uppercase() }) {
            group = "build"
            description = "Builds apps/ui into the ${variant.name} APK's assets (the hybrid preview)."
            repoRoot.set(hybridRepoRoot)
            plugin.set(hybridPlugin)
            sources.from(
                fileTree(hybridRepoRoot.resolve("apps/ui/src")),
                hybridRepoRoot.resolve("apps/ui/build.mjs"),
                hybridRepoRoot.resolve("apps/ui/package.json"),
                hybridRepoRoot.resolve("package-lock.json"),
                hybridRepoRoot.resolve("packages/conversation/src/index.ts"),
                hybridRepoRoot.resolve("packages/conversation/src/markdownFiles.ts"),
                fileTree(hybridRepoRoot.resolve("packages/theme/src")),
                fileTree(hybridRepoRoot.resolve("packages/theme/fonts")),
                fileTree(hybridPluginDir.resolve("src")),
                hybridPluginDir.resolve("styles.css"),
            )
        }
        variant.sources.assets?.addGeneratedSourceDirectory(task, BuildHybridUi::outputDir)
        val tokens = tasks.register<GenerateGjTokens>("generateGjTokens" + variant.name.replaceFirstChar { it.uppercase() }) {
            group = "build"
            description = "Generates the Compose tokens, themes and icons for ${variant.name} from packages/theme and apps/ui/src/styles/tokens.css."
            repoRoot.set(hybridRepoRoot)
            sources.from(
                fileTree(hybridRepoRoot.resolve("packages/theme/src")),
                hybridRepoRoot.resolve("apps/ui/src/styles/tokens.css"),
                hybridRepoRoot.resolve("apps/ui/src/gallery/icons.js"),
                hybridRepoRoot.resolve("apps/ui/gen-kotlin.mjs"),
                hybridRepoRoot.resolve("package-lock.json"),
            )
        }
        variant.sources.kotlin?.addGeneratedSourceDirectory(tokens, GenerateGjTokens::outputDir)
    }
}

dependencies {
    implementation(project(":android-call"))
    // The home-screen widget for usage (Android 12 and later); a build for older Android can leave it out.
    implementation(project(":usage-widget"))
    implementation("androidx.core:core-telecom:1.1.0")
    // Terminal renderers (TerminalSurface.kt): Ghostty is the default, termlib selectable for comparison.
    implementation("io.github.sagernet:libghostty-android:0.1.0-alpha02")
    implementation("io.github.sagernet:libghostty-android-compose:0.1.0-alpha02")
    implementation("org.connectbot:termlib:0.4.0")
    implementation("com.google.android.gms:play-services-wearable:19.0.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.10.2")

    // 2026.09.00 is the first BOM with Compose 1.12.
    val composeBom = platform("androidx.compose:compose-bom:2026.09.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.navigation:navigation-compose:2.9.0")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-service:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    // Links in the native view open in Custom Tabs; Godkjenn/Avslå from a notification runs as a WorkManager job.
    implementation("androidx.browser:browser:1.10.0")
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    // The hybrid preview (design 07, F0): apps/ui from the APK's assets through WebViewAssetLoader.
    implementation("androidx.webkit:webkit:1.18.0")

    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
}
