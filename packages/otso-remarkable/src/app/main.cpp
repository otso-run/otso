#include "appcontroller.h"
#include <QDir>
#include <QFontDatabase>
#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QQuickWindow>
#include <QStyleHints>

int main(int argc, char *argv[]) {
    QGuiApplication app(argc, argv);
    app.setApplicationName("otso-remarkable");
    // No blinking: a blinking cursor makes e-ink redraw and flash. The cursor is a steady line (see Theme).
    app.styleHints()->setCursorFlashTime(0);
    // iA Writer Quattro for the interface, Duo for writing, Mono for code (built in; see fonts/LICENSE.md).
    for (const QString &f : QDir(":/fonts").entryList({"*.ttf"})) QFontDatabase::addApplicationFont(":/fonts/" + f);
    AppController controller(nullptr);
    app.installEventFilter(&controller);
    AppController::s_instance = &controller;
    QQmlApplicationEngine engine;
    QObject::connect(&engine, &QQmlApplicationEngine::objectCreationFailed, &app, []() { QCoreApplication::exit(-1); }, Qt::QueuedConnection);
    engine.loadFromModule("Otso", "Main");
    for (QObject *o : engine.rootObjects())
        if (auto *w = qobject_cast<QQuickWindow *>(o)) {
            QObject::connect(w, &QQuickWindow::beforeSynchronizing, &controller, &AppController::frameSyncing, Qt::DirectConnection);
            QObject::connect(w, &QQuickWindow::afterRendering, &controller, &AppController::frameRendered, Qt::DirectConnection);
            QObject::connect(w, &QQuickWindow::frameSwapped, &controller, &AppController::frameShown);
        }
    return app.exec();
}
