#include "appcontroller.h"
#include <QDir>
#include <QFontDatabase>
#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QQuickWindow>
#include <QStyleHints>
#include <QKeyEvent>
#include <QTimer>
#include <memory>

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
            QObject::connect(w, &QQuickWindow::afterSynchronizing, &controller, &AppController::frameSynced, Qt::DirectConnection);
            QObject::connect(w, &QQuickWindow::beforeRendering, &controller, &AppController::frameRenderStarting, Qt::DirectConnection);
            QObject::connect(w, &QQuickWindow::afterRendering, &controller, &AppController::frameRendered, Qt::DirectConnection);
            QObject::connect(w, &QQuickWindow::frameSwapped, &controller, &AppController::frameShown);
        }
    if (controller.typeBench()) {
        // Types 80 letters at the end of the note (or near its top), one every 150 ms, then quits.
        auto *timer = new QTimer(&app);
        auto n = std::make_shared<int>(0);
        QObject::connect(timer, &QTimer::timeout, &app, [&engine, n, timer] {
            auto *w = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
            if (!w) return;
            if (*n == 0) {   // the editor: put the cursor at the end of the text, or (OTSO_TYPEBENCH=middle) near the top
                const bool middle = qEnvironmentVariable("OTSO_TYPEBENCH") == "middle";
                QCoreApplication::postEvent(w, new QKeyEvent(QEvent::KeyPress, middle ? Qt::Key_Home : Qt::Key_End, Qt::ControlModifier));
                for (int i = 0; middle && i < 3; ++i) QCoreApplication::postEvent(w, new QKeyEvent(QEvent::KeyPress, Qt::Key_Down, Qt::NoModifier));
            }
            if (++*n > 81) { timer->stop(); QCoreApplication::quit(); return; }
            const QChar c = QChar('a' + (*n % 26));
            QCoreApplication::postEvent(w, new QKeyEvent(QEvent::KeyPress, Qt::Key_A + (*n % 26), Qt::NoModifier, QString(c)));
            QCoreApplication::postEvent(w, new QKeyEvent(QEvent::KeyRelease, Qt::Key_A + (*n % 26), Qt::NoModifier, QString(c)));
        });
        QTimer::singleShot(3000, timer, [timer] { timer->start(150); });
    }
    return app.exec();
}
