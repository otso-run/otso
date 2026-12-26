cmake_minimum_required(VERSION 3.16)
# The app's version is the newest one in its release notes, so a new version always comes with notes.
file(STRINGS ${CMAKE_CURRENT_SOURCE_DIR}/release-notes.md OTSO_NOTES_VERSIONS REGEX "^## ")
list(GET OTSO_NOTES_VERSIONS 0 OTSO_NOTES_VERSION)
string(REGEX REPLACE "^## +" "" OTSO_NOTES_VERSION "${OTSO_NOTES_VERSION}")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS release-notes.md)
project(otso_remarkable VERSION ${OTSO_NOTES_VERSION} LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
option(OTSO_TESTS "Build the tests (on a computer, not the tablet)" OFF)
option(OTSO_APP "Build the app" ON)

find_package(Qt6 REQUIRED COMPONENTS Core Network Quick)
qt_standard_project_setup(REQUIRES 6.5)

# Automerge, for the drafts hub: a small Rust library (automerge/) with a C API, built with cargo.
# A cross build (the tablet) targets armv7-unknown-linux-gnueabihf; rustup must have that target.
set(OTSO_RUST_TARGET "" CACHE STRING "Rust target triple for the Automerge library (empty: the host)")
if(NOT OTSO_RUST_TARGET AND CMAKE_CROSSCOMPILING)
  set(OTSO_RUST_TARGET armv7-unknown-linux-gnueabihf)
endif()
set(OTSO_AM_DIR ${CMAKE_CURRENT_SOURCE_DIR}/automerge)
set(OTSO_AM_OUT ${CMAKE_CURRENT_BINARY_DIR}/automerge)
if(OTSO_RUST_TARGET)
  set(OTSO_AM_LIB ${OTSO_AM_OUT}/${OTSO_RUST_TARGET}/release/libotso_automerge.a)
  set(OTSO_AM_ARGS --target ${OTSO_RUST_TARGET})
else()
  set(OTSO_AM_LIB ${OTSO_AM_OUT}/release/libotso_automerge.a)
  set(OTSO_AM_ARGS)
endif()
find_program(CARGO cargo HINTS $ENV{HOME}/.cargo/bin REQUIRED)
add_custom_command(OUTPUT ${OTSO_AM_LIB}
  COMMAND ${CARGO} build --release --lib --locked --manifest-path ${OTSO_AM_DIR}/Cargo.toml --target-dir ${OTSO_AM_OUT} ${OTSO_AM_ARGS}
  DEPENDS ${OTSO_AM_DIR}/src/lib.rs ${OTSO_AM_DIR}/Cargo.toml ${OTSO_AM_DIR}/Cargo.lock
  COMMENT "Building the Automerge library with cargo")
add_custom_target(otso_automerge_build DEPENDS ${OTSO_AM_LIB})
add_library(otso_automerge STATIC IMPORTED)
set_target_properties(otso_automerge PROPERTIES IMPORTED_LOCATION ${OTSO_AM_LIB} INTERFACE_INCLUDE_DIRECTORIES ${OTSO_AM_DIR}/include)
add_dependencies(otso_automerge otso_automerge_build)
find_package(Threads REQUIRED)

# The Micropub, IndieAuth, storage and queue code, with no interface: tested on a computer.
add_library(otso_core STATIC
  src/core/model.cpp src/core/text.cpp src/core/social.cpp src/core/payload.cpp src/core/post.cpp
  src/core/net.cpp src/core/store.cpp src/core/draftsync.cpp src/core/outbox.cpp src/core/setupserver.cpp
  src/core/draftdoc.cpp src/core/drafthub.cpp src/core/tabletinfo.cpp src/core/releasenotes.cpp src/core/draftorder.cpp
  src/core/postlinks.cpp src/core/mentions.cpp)
target_include_directories(otso_core PUBLIC src/core)
target_link_libraries(otso_core PUBLIC Qt6::Core Qt6::Network otso_automerge Threads::Threads ${CMAKE_DL_LIBS} m)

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
    src/app/fastmode.h src/app/fastmode.cpp src/app/markdown.h src/app/markdown.cpp src/app/textboost.h src/app/textboost.cpp src/app/wifi.h src/app/wifi.cpp src/app/powerkey.h src/app/powerkey.cpp src/app/tablet.h src/app/tablet.cpp src/app/githubsync.h src/app/githubsync.cpp src/app/drafthubapp.h src/app/drafthubapp.cpp
  QML_FILES
    src/app/qml/Main.qml src/app/qml/Theme.qml src/app/qml/Btn.qml src/app/qml/Field.qml src/app/qml/Area.qml
    src/app/qml/HomePage.qml src/app/qml/ComposerPage.qml src/app/qml/DetailsPage.qml src/app/qml/DrawingPage.qml
    src/app/qml/SettingsPage.qml src/app/qml/SignInPage.qml src/app/qml/OutboxPage.qml src/app/qml/WifiPage.qml src/app/qml/SocialPage.qml
    src/app/qml/PostPage.qml src/app/qml/Choice.qml src/app/qml/Cursor.qml src/app/qml/Toggle.qml src/app/qml/Page.qml src/app/qml/FormatBar.qml src/app/qml/KindPicker.qml src/app/qml/PublishBar.qml src/app/qml/ScreenKeyboard.qml src/app/qml/Battery.qml src/app/qml/WhatsNew.qml src/app/qml/TagsPage.qml src/app/qml/TagField.qml src/app/qml/TagPill.qml)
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
# Live editing of the open draft through the drafts hub needs Qt WebSockets; without it, drafts still sync in rounds.
find_package(Qt6 QUIET COMPONENTS WebSockets)
if(Qt6WebSockets_FOUND)
  target_link_libraries(otso PRIVATE Qt6::WebSockets)
  target_compile_definitions(otso PRIVATE OTSO_WEBSOCKETS)
  message(STATUS "Drafts hub: live editing on (Qt WebSockets found)")
else()
  message(STATUS "Drafts hub: live editing off (no Qt WebSockets)")
endif()
# iA Writer fonts (SIL Open Font License 1.1, see fonts/LICENSE.md), unmodified, built into the app.
file(GLOB OTSO_FONTS RELATIVE ${CMAKE_CURRENT_SOURCE_DIR} fonts/*.ttf)
qt_add_resources(otso otso_fonts PREFIX "/" FILES ${OTSO_FONTS})
# Line icons from Lucide (ISC licence, see icons/LICENSE), drawn to PNG at 1.75 px strokes.
file(GLOB OTSO_ICONS RELATIVE ${CMAKE_CURRENT_SOURCE_DIR} icons/*.png)
qt_add_resources(otso otso_icons PREFIX "/" FILES ${OTSO_ICONS} images/logo.png)
qt_add_resources(otso otso_notes PREFIX "/" FILES release-notes.md)
# When it was built, for Settings: written anew on every build.
add_custom_target(otso_buildtime BYPRODUCTS ${CMAKE_CURRENT_BINARY_DIR}/buildtime.h
  COMMAND ${CMAKE_COMMAND} -DOUT=${CMAKE_CURRENT_BINARY_DIR}/buildtime.h -P ${CMAKE_CURRENT_SOURCE_DIR}/scripts/buildtime.cmake)
add_dependencies(otso otso_buildtime)
target_include_directories(otso PRIVATE ${CMAKE_CURRENT_BINARY_DIR})
# The power-button launcher: plain C++, no Qt, runs as a small service on the tablet.
add_executable(otso-tripletap src/launcher/tripletap.cpp)
endif()

if(OTSO_TESTS)
  find_package(Qt6 REQUIRED COMPONENTS Test)
  enable_testing()
  foreach(t payload_test post_test net_test outbox_test setup_test draftsync_test drafthub_test tabletinfo_test releasenotes_test draftorder_test writing_test)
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
