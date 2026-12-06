#include "textboost.h"
#include <QAbstractTextDocumentLayout>
#include <QTextDocument>
#include <private/qquicktextedit_p_p.h>
#include <private/qquickwindow_p.h>
#include <private/qsgabstractrenderer_p.h>
#include <QSGTransformNode>
#include <QElapsedTimer>

static bool boostOff() { return qEnvironmentVariableIsSet("OTSO_NO_TEXTBOOST"); }

FastTextEdit::FastTextEdit(QQuickItem *parent) : QQuickTextEdit(parent) {
    if (boostOff()) return;
    auto *d = QQuickTextEditPrivate::get(this);
    // QQuickTextControl isn't exported, so everything about it goes through its meta-object.
    // Qt connects it with qmlobject_connect (by method index), which this disconnect finds.
    QObject *control = reinterpret_cast<QObject *>(d->control);
    const int sig = control ? control->metaObject()->indexOfSignal("textChanged()") : -1;
    const int slot = metaObject()->indexOfSlot("q_textChanged()");
    if (sig < 0 || slot < 0) return;   // a Qt that changed this: leave it as it is
    if (!QMetaObject::disconnect(control, sig, this, slot)) return;
    connect(control, SIGNAL(textChanged()), this, SLOT(textChanged()));
    m_boost = true;
}

// q_textChanged() as in Qt 6.10, without markDirtyNodesForRange(0, all) unless the layout moved.
void FastTextEdit::textChanged() {
    auto *d = QQuickTextEditPrivate::get(this);
    d->textCached = false;
    QTextDocument *doc = d->document;
    for (QTextBlock it = doc->begin(); it != doc->end(); it = it.next()) {
        d->contentDirection = d->textDirection(it.text());
        if (d->contentDirection != Qt::LayoutDirectionAuto) break;
    }
    d->determineHorizontalAlignment();
    d->updateDefaultTextOption();
    QMetaObject::invokeMethod(this, "updateSize", Qt::DirectConnection);   // private slots

    // The lines below the edit only move when the block count or the document's height changes.
    const int blocks = doc->blockCount();
    const qreal height = doc->documentLayout()->documentSize().height();
    if (blocks != m_blocks || !qFuzzyCompare(height + 1, m_height + 1))
        QMetaObject::invokeMethod(this, "updateWholeDocument", Qt::DirectConnection);
    m_blocks = blocks;
    m_height = height;

    if (isComponentComplete()) {
        polish();
        d->updateType = QQuickTextEditPrivate::UpdatePaintNode;
        update();
    }
    emit QQuickTextEdit::textChanged();
    if (hasActiveFocus()) emit textEdited();   // Qt asks the control (not exported); nothing here uses textEdited
}

namespace {
// QSGRootNode keeps its renderers in a private list; this reaches it without changing Qt's headers
// (an explicit instantiation may name a private member).
struct RootRenderers { using type = QList<QSGAbstractRenderer *> QSGRootNode::*; friend type renderersOf(RootRenderers); };
template <typename Tag, typename Tag::type M> struct Reach { friend typename Tag::type renderersOf(Tag) { return M; } };
template struct Reach<RootRenderers, &QSGRootNode::m_renderers>;

// nodeChanged() is protected; a pointer to it, taken inside a subclass, calls any renderer's.
struct Call : QSGAbstractRenderer {
    static void forward(QSGAbstractRenderer *r, QSGNode *n, QSGNode::DirtyState s) { (r->*(&Call::nodeChanged))(n, s); }
};
}

// Stands in for the window's renderers while TextEdit updates its nodes: passes every change on,
// except a setMatrix() that left a node exactly where it was. Works with any renderer, including
// reMarkable's own (libqsgepaper), which doesn't share Qt's software renderer's classes.
class MatrixFilter : public QSGAbstractRenderer {
public:
    QList<QSGAbstractRenderer *> real;
    QHash<QSGNode *, QMatrix4x4> before;
    int dropped = 0;
    void renderScene() override {}
protected:
    void nodeChanged(QSGNode *n, QSGNode::DirtyState s) override {
        if (s == QSGNode::DirtyMatrix) {
            const auto it = before.constFind(n);
            if (it != before.constEnd() && *it == static_cast<QSGTransformNode *>(n)->matrix()) { ++dropped; ++TextBoostStats::held; return; }
            ++TextBoostStats::moved;
        } else if (s & QSGNode::DirtyNodeAdded) ++TextBoostStats::added;
        else if (s & QSGNode::DirtyNodeRemoved) ++TextBoostStats::removed;
        else ++TextBoostStats::other;
        for (QSGAbstractRenderer *r : std::as_const(real)) Call::forward(r, n, s);
    }
};

FastTextEdit::~FastTextEdit() = default;

QSGNode *FastTextEdit::updatePaintNode(QSGNode *old, UpdatePaintNodeData *data) {
    QElapsedTimer clock;
    clock.start();
    QSGNode *node = boostedUpdate(old, data);
    ++TextBoostStats::updates;
    TextBoostStats::updateNs += clock.nsecsElapsed();
    return node;
}

QSGNode *FastTextEdit::boostedUpdate(QSGNode *old, UpdatePaintNodeData *data) {
    QSGRootNode *root = nullptr;
    if (m_boost && old && old->type() == QSGNode::TransformNodeType) {
        for (QSGNode *p = old->parent(); p; p = p->parent()) {
            if (p->type() != QSGNode::RootNodeType) continue;
            if (root) { root = nullptr; break; }   // nested roots (a layer): leave it to Qt
            root = static_cast<QSGRootNode *>(p);
        }
    }
    if (!root) return QQuickTextEdit::updatePaintNode(old, data);

    if (!m_filter) m_filter = std::make_unique<MatrixFilter>();
    m_filter->before.clear();
    m_filter->before.insert(old, static_cast<QSGTransformNode *>(old)->matrix());
    for (QSGNode *c = old->firstChild(); c; c = c->nextSibling())
        if (c->type() == QSGNode::TransformNodeType) m_filter->before.insert(c, static_cast<QSGTransformNode *>(c)->matrix());

    auto &renderers = root->*renderersOf(RootRenderers());
    m_filter->real = renderers;
    renderers = { m_filter.get() };
    QSGNode *node = QQuickTextEdit::updatePaintNode(old, data);
    renderers = m_filter->real;
    m_filter->before.clear();
    return node;
}
