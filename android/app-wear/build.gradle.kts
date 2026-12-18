// :app-wear: the watch's own client, connected to the host directly (design 02, 4.8 and K4).
// Same applicationId and signing key as :app-phone, which the Wearable Data Layer requires.
import java.io.File
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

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
    namespace = "no.nyta.gjetrlive.wear"
    compileSdk = 36

    defaultConfig {
        // The Kotlin packages and namespace keep no.nyta.gjetrlive: only the installed id moved (0.4.1).
        applicationId = "no.kaupang.gjetr"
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
    implementation("androidx.wear:wear-ongoing:1.1.1")
    implementation("com.google.android.gms:play-services-wearable:19.0.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.10.2")

    val composeBom = platform("androidx.compose:compose-bom:2025.05.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.wear.compose:compose-material:1.4.1")
    implementation("androidx.wear.compose:compose-foundation:1.4.1")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-service:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")

    testImplementation("junit:junit:4.13.2")
}
