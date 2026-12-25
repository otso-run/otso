plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// CI passes a rising build number, so each published build installs over the one before. Local builds stay at 2.
val buildNumber = providers.gradleProperty("otsoBuildNumber").orNull?.toInt()
// The app's version is the newest one in its release notes, so a new version always comes with notes.
val release = Regex("(?m)^## (.+)$").find(file("src/main/assets/release-notes.md").readText())!!.groupValues[1].trim()
// The key that signs published builds, a PKCS#12 file with the alias "otso". Without it, preview builds are unsigned.
val previewKeystore = providers.environmentVariable("OTSO_ANDROID_KEYSTORE").orNull

android {
    namespace = "run.otso.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "run.otso.app"
        minSdk = 26
        targetSdk = 36
        versionCode = buildNumber ?: 2
        versionName = if (buildNumber == null) release else "$release.$buildNumber"
        buildConfigField("String", "OTSO_RELEASE", "\"$release\"")
        // When it was built, shown in Settings.
        buildConfigField("long", "BUILD_TIME", "${System.currentTimeMillis()}L")
        // IndieAuth client ID: the page that describes the app, as on iOS.
        buildConfigField("String", "OTSO_CLIENT_ID", "\"${providers.gradleProperty("otsoClientId").getOrElse("https://www.otso.run/app/")}\"")
        // Otso's GitHub OAuth app for Drafts on GitHub (device flow, no secret). Pass -PotsoGitHubClientId= (empty) for token sign-in only.
        buildConfigField("String", "OTSO_GITHUB_CLIENT_ID", "\"${providers.gradleProperty("otsoGitHubClientId").getOrElse("Ov23liFMoaYNJoaP3dUF")}\"")
    }

    signingConfigs {
        if (previewKeystore != null) {
            create("preview") {
                storeFile = file(previewKeystore)
                storeType = "PKCS12"
                storePassword = providers.environmentVariable("OTSO_ANDROID_KEYSTORE_PASSWORD").get()
                keyAlias = "otso"
                keyPassword = storePassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
        // What CI publishes from main for people to install: not debuggable, and not shrunk until R8 has been tried on a device.
        create("preview") {
            initWith(getByName("release"))
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("preview")
            // Phones and tablets only, which leaves out a quarter of the download that is for emulators.
            ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
            matchingFallbacks += "release"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        // The automerge jar carries desktop libraries for core's tests; Android gets its own from androidnative.
        resources.excludes += "native/**"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
    implementation(project(":core"))
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.androidx.browser)
    implementation(libs.coil.compose)
    implementation(libs.glance.appwidget)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.automerge.android)
    implementation(libs.okhttp)
    debugImplementation(libs.compose.ui.tooling)
}
