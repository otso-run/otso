import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// What voice typing needs from Android to go on with the phone locked. A module of its own because the Light SDK lets a
// tool's own sources use neither services nor media sessions; build.sh includes it as :otso-voice.
plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
}

android {
    namespace = "run.otso.voice"
    compileSdk = rootProject.ext["compileSdk"] as Int
    defaultConfig { minSdk = rootProject.ext["minSdk"] as Int }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}
