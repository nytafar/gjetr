// :app-phone: Compose UI, CallService, TelecomCallSurface, pairing (design 02, 4.8 and K3).
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Sideload signing, as in livesync-native: a properties file outside the repo (storeFile,
// storePassword, keyAlias, keyPassword). The watch app uses the same key and applicationId, which
// the Wearable Data Layer requires.
val signingFile = (findProperty("gjetr.signing") as String?)
    ?: System.getenv("GJETR_SIGNING")
    ?: "${System.getProperty("user.home")}/.config/gjetr-live-android/sideload.properties"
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
        applicationId = "no.nyta.gjetrlive"
        minSdk = 30
        targetSdk = 35
        versionCode = (findProperty("gjetr.versionCode") as String?)?.toInt() ?: 1
        versionName = (findProperty("gjetr.versionName") as String?) ?: "0.1.0-dev"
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

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(project(":android-call"))
    implementation("androidx.core:core-telecom:1.1.0")
    // Terminal renderers (TerminalSurface.kt): Ghostty is the default, termlib selectable for comparison.
    implementation("io.github.sagernet:libghostty-android:0.1.0-alpha02")
    implementation("io.github.sagernet:libghostty-android-compose:0.1.0-alpha02")
    implementation("org.connectbot:termlib:0.4.0")
    implementation("com.google.android.gms:play-services-wearable:19.0.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.10.2")

    val composeBom = platform("androidx.compose:compose-bom:2025.05.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.navigation:navigation-compose:2.9.0")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-service:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
}
