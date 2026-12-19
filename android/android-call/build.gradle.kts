// :android-call: the Android adapters both apps share. WebRtcMediaPeer, the CallStyle notification,
// NotificationCallSurface and the pairing store. Thin: the logic lives in :core.
plugins {
    id("com.android.library")
}

android {
    namespace = "no.nyta.gjetrlive.call"
    compileSdk = 36

    defaultConfig {
        minSdk = (findProperty("gjetr.minSdk") as String?)?.toInt() ?: 30
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        abortOnError = true
        warningsAsErrors = false
        lintConfig = rootProject.file("lint.xml")
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    api(project(":core"))
    api("io.github.webrtc-sdk:android:150.7871.10")
    api("androidx.core:core-ktx:1.16.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
}
