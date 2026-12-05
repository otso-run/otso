cmake_minimum_required(VERSION 3.16)
project(otso_remarkable VERSION 0.1.0 LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
option(OTSO_TESTS "Build the tests (on a computer, not the tablet)" OFF)
option(OTSO_APP "Build the app" ON)

find_package(Qt6 REQUIRED COMPONENTS Core Network Quick)
qt_standard_project_setup(REQUIRES 6.5)

# The Micropub, IndieAuth, storage and queue code, with no interface: tested on a computer.
add_library(otso_core STATIC
  src/core/model.cpp src/core/text.cpp src/core/social.cpp src/core/payload.cpp src/core/post.cpp
  src/core/net.cpp src/core/store.cpp src/core/draftsync.cpp src/core/outbox.cpp src/core/setupserver.cpp)
target_include_directories(otso_core PUBLIC src/core)
target_link_libraries(otso_core PUBLIC Qt6::Core Qt6::Network)

if(OTSO_APP)
qt_add_executable(otso src/app/main.cpp)
# The QML files live in src/app/qml but are served from the module's root, so they find the C++ types.
file(GLOB OTSO_QML RELATIVE ${CMAKE_CURRENT_SOURCE_DIR} src/app/qml/*.qml)
foreach(f ${OTSO_QML})
  get_filename_component(n ${f} NAME)
  set_source_files_properties(${f} PROPERTIES QT_RESOURCE_ALIAS ${n})
endforeach()
set_source_files_properties(src/app/qml/Theme.qml PROPERTIES QT_QML_SINGLETON_TYPE TRUE)
qt_add_qml_module(otso URI Otso VERSION 1.0
  SOURCES
    src/app/appcontroller.h src/app/appcontroller.cpp src/app/pencanvas.h src/app/pencanvas.cpp
    src/app/fastmode.h src/app/fastmode.cpp src/app/markdown.h src/app/markdown.cpp src/app/textboost.h src/app/textboost.cpp src/app/epaperspy.h src/app/epaperspy.cpp src/app/wifi.h src/app/wifi.cpp src/app/powerkey.h src/app/powerkey.cpp src/app/githubsync.h src/app/githubsync.cpp
  QML_FILES
    src/app/qml/Main.qml src/app/qml/Theme.qml src/app/qml/Btn.qml src/app/qml/Field.qml src/app/qml/Area.qml
    src/app/qml/HomePage.qml src/app/qml/ComposerPage.qml src/app/qml/DetailsPage.qml src/app/qml/DrawingPage.qml
    src/app/qml/SettingsPage.qml src/app/qml/SignInPage.qml src/app/qml/OutboxPage.qml src/app/qml/WifiPage.qml src/app/qml/SocialPage.qml
    src/app/qml/PostPage.qml src/app/qml/Choice.qml src/app/qml/Cursor.qml src/app/qml/Toggle.qml src/app/qml/Page.qml src/app/qml/FormatBar.qml src/app/qml/KindPicker.qml)
target_include_directories(otso PRIVATE src/app)
# The commit it was built from, shown in Settings, so it's easy to tell which build is on the tablet.
# A build without git (such as in a container) can pass it: -DOTSO_BUILD_ID=<commit>.
if(OTSO_BUILD_ID)
  set(OTSO_BUILD "${OTSO_BUILD_ID}")
else()
  execute_process(COMMAND git rev-parse --short HEAD WORKING_DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}
                  OUTPUT_VARIABLE OTSO_BUILD OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
endif()
if(NOT OTSO_BUILD)
  set(OTSO_BUILD "local")
endif()
# The public client ID of Otso's GitHub OAuth app, for drafts on GitHub (the same app as the iPhone's).
set(OTSO_GITHUB_CLIENT_ID "Ov23liFMoaYNJoaP3dUF" CACHE STRING "GitHub OAuth app client ID (public)")
target_compile_definitions(otso PRIVATE OTSO_VERSION="${PROJECT_VERSION}" OTSO_BUILD="${OTSO_BUILD}" OTSO_GITHUB_CLIENT_ID="${OTSO_GITHUB_CLIENT_ID}")
# TextBoost reaches into QQuickTextEdit (private API, Qt 6.10) to stop whole-document repaints while typing.
find_package(Qt6 REQUIRED COMPONENTS QuickPrivate DBus)
target_link_libraries(otso PRIVATE otso_core Qt6::Quick Qt6::QuickPrivate Qt6::DBus ${CMAKE_DL_LIBS})
# src/app/epaperspy.cpp stands in for one libqsgepaper function, which only works if the
# executable exports it.
set_target_properties(otso PROPERTIES ENABLE_EXPORTS ON)
# iA Writer fonts (SIL Open Font License 1.1, see fonts/LICENSE.md), unmodified, built into the app.
file(GLOB OTSO_FONTS RELATIVE ${CMAKE_CURRENT_SOURCE_DIR} fonts/*.ttf)
qt_add_resources(otso otso_fonts PREFIX "/" FILES ${OTSO_FONTS})
# Line icons from Lucide (ISC licence, see icons/LICENSE), drawn to PNG at 1.75 px strokes.
file(GLOB OTSO_ICONS RELATIVE ${CMAKE_CURRENT_SOURCE_DIR} icons/*.png)
qt_add_resources(otso otso_icons PREFIX "/" FILES ${OTSO_ICONS} images/logo.png)
# The power-button launcher: plain C++, no Qt, runs as a small service on the tablet.
add_executable(otso-tripletap src/launcher/tripletap.cpp)
endif()

if(OTSO_TESTS)
  find_package(Qt6 REQUIRED COMPONENTS Test)
  enable_testing()
  foreach(t payload_test post_test net_test outbox_test setup_test draftsync_test)
    add_executable(${t} tests/${t}.cpp tests/fakesite.cpp)
    target_include_directories(${t} PRIVATE tests)
    target_link_libraries(${t} PRIVATE otso_core Qt6::Test)
    add_test(NAME ${t} COMMAND ${t})
  endforeach()
  # The editor's list edits (checklists, Return, Tab, numbering): plain functions, tested without a screen.
  add_executable(markdown_test tests/markdown_test.cpp src/app/markdown.cpp)
  set_target_properties(markdown_test PROPERTIES AUTOMOC ON)
  target_include_directories(markdown_test PRIVATE src/app)
  target_link_libraries(markdown_test PRIVATE Qt6::Quick Qt6::Test)
  add_test(NAME markdown_test COMMAND markdown_test)
endif()
