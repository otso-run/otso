#include "fastmode.h"
#include <QLibraryInfo>
#include <QMetaEnum>
#include <QMetaProperty>
#include <dlfcn.h>
#include <new>
#include <cstring>

FastMode::FastMode(QQuickItem *parent) : QQuickItem(parent) {}

static void *epaperHandle() {
    const QString path = QLibraryInfo::path(QLibraryInfo::PluginsPath) + "/scenegraph/libqsgepaper.so";
    void *h = dlopen(path.toLocal8Bit().constData(), RTLD_NOW | RTLD_NOLOAD);
    return h ? h : dlopen("libqsgepaper.so", RTLD_NOW | RTLD_NOLOAD);
}

// Lists the modes from the class's meta-object without creating anything.
void FastMode::componentComplete() {
    QQuickItem::componentComplete();
    void *h = epaperHandle();
    if (!h) { m_status = "fast mode: epaper plugin not loaded"; emit changed(); return; }
    auto *mo = static_cast<const QMetaObject *>(dlsym(h, "_ZN16EPScreenModeItem16staticMetaObjectE"));
    if (!mo) { m_status = "fast mode: EPScreenModeItem not found"; emit changed(); return; }
    const int pi = mo->indexOfProperty("mode");
    if (pi < 0 || !mo->property(pi).isEnumType()) { m_status = "fast mode: no mode enum"; emit changed(); return; }
    const QMetaEnum e = mo->property(pi).enumerator();
    for (int i = 0; i < e.keyCount(); ++i) m_modes << QString("%1=%2").arg(e.key(i)).arg(e.value(i));
    m_status = QString("fast mode available (%1 modes)").arg(e.keyCount());
    // A mode set in QML before the item was complete is applied now.
    const QString wanted = m_mode;
    m_mode = "default";
    m_complete = true;
    if (!wanted.isEmpty() && wanted != "default") setMode(wanted);
    emit changed();
}

// Creates the real item the first time a mode is picked.
bool FastMode::ensureInner() {
    if (m_inner) return true;
    void *h = epaperHandle();
    using Ctor = void (*)(void *, QQuickItem *);
    auto ctor = h ? reinterpret_cast<Ctor>(dlsym(h, "_ZN16EPScreenModeItemC1EP10QQuickItem")) : nullptr;
    if (!ctor) return false;
    // sizeof(EPScreenModeItem) is unknown; allocate generously. Freed through the QObject parent
    // (virtual destructor + global operator delete), which matches this allocation.
    void *mem = ::operator new(4096);
    memset(mem, 0, 4096);
    ctor(mem, this);
    m_inner = static_cast<QQuickItem *>(mem);
    m_inner->setParentItem(this);
    m_inner->setParent(this);
    m_inner->setWidth(width()); m_inner->setHeight(height());
    connect(this, &QQuickItem::widthChanged, m_inner, [this] { m_inner->setWidth(width()); });
    connect(this, &QQuickItem::heightChanged, m_inner, [this] { m_inner->setHeight(height()); });
    return true;
}

void FastMode::setMode(const QString &m) {
    if (!m_complete) { m_mode = m; return; }
    if (m.isEmpty() || m == "default") return;
    if (!ensureInner()) { m_status = "fast mode: could not create item"; emit changed(); return; }
    const QMetaObject *mo = m_inner->metaObject();
    const int pi = mo->indexOfProperty("mode");
    if (pi < 0) return;
    const QMetaEnum e = mo->property(pi).enumerator();
    bool ok = false;
    const int v = e.keyToValue(m.toLatin1().constData(), &ok);
    if (!ok) return;
    mo->property(pi).write(m_inner, v);
    m_mode = QString::fromLatin1(e.valueToKey(mo->property(pi).read(m_inner).toInt()));
    emit changed();
}
