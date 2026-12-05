#include "appcontroller.h"
#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QStyleHints>

int main(int argc, char *argv[]) {
    QGuiApplication app(argc, argv);
    app.setApplicationName("otso-remarkable");
    // No blinking: a blinking cursor makes e-ink redraw and flash. The cursor is a steady line (see Theme).
    app.styleHints()->setCursorFlashTime(0);
    AppController controller(nullptr);
    app.installEventFilter(&controller);
    AppController::s_instance = &controller;
    QQmlApplicationEngine engine;
    QObject::connect(&engine, &QQmlApplicationEngine::objectCreationFailed, &app, []() { QCoreApplication::exit(-1); }, Qt::QueuedConnection);
    engine.loadFromModule("Otso", "Main");
    return app.exec();
}
