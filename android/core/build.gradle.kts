// :core is pure Kotlin/JVM (no android.*): protocol types, CallClient, the ports, OkHttpConnector
// and the fakes. Tested against the shared fixtures in ../../fixtures (design 02, ch. 7).
plugins {
    id("org.jetbrains.kotlin.jvm")
    id("org.jetbrains.kotlin.plugin.serialization")
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
    api("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
    api("com.squareup.okhttp3:okhttp:4.12.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}

// -Pgjetr.fixtures=<dir> checks against another checkout's fixtures (e.g. the host track's branch).
val fixturesDir = (findProperty("gjetr.fixtures") as String?)?.let(::file) ?: rootDir.resolve("../fixtures")

tasks.test {
    systemProperty("gjetr.fixtures", fixturesDir.absolutePath)
    // Design 06: the lookback simulation plays a real clip; -Pgjetr.lookbackOut=<file> writes what it would send.
    systemProperty("gjetr.audio", rootDir.resolve("../e2e/audio").absolutePath)
    (findProperty("gjetr.lookbackOut") as String?)?.let { systemProperty("gjetr.lookbackOut", it) }
    filter { excludeTestsMatching("*CrossTest") }
    inputs.dir(fixturesDir).withPropertyName("fixtures")
}

// Level 4 (design 02, ch. 7): a full call over a real WebSocket against `gjetr-live serve --fake`.
// Started by `npm run test:cross` at the repo root, which sets GJETR_LIVE_ENDPOINT.
tasks.register<Test>("crossTest") {
    description = "Runs CrossTest against the host in GJETR_LIVE_ENDPOINT."
    group = "verification"
    testClassesDirs = sourceSets["test"].output.classesDirs
    classpath = sourceSets["test"].runtimeClasspath
    filter { includeTestsMatching("*CrossTest") }
    environment("GJETR_LIVE_ENDPOINT", System.getenv("GJETR_LIVE_ENDPOINT") ?: "")
    outputs.upToDateWhen { false }
    testLogging { events("passed", "failed", "skipped"); showStandardStreams = true; exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
