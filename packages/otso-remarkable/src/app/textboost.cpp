#include "textboost.h"
#include <QAbstractTextDocumentLayout>
#include <QTextDocument>
#include <private/qquicktextedit_p_p.h>
#include <private/qquickwindow_p.h>
#include <private/qsgabstractsoftwarerenderer_p.h>
#include <private/qsgsoftwarerenderablenode_p.h>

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
struct Seen { QSGSoftwareRenderableNode *renderable; QRect rect; bool dirty; };
void collect(QSGNode *n, QSGAbstractSoftwareRenderer *r, QHash<QSGNode *, Seen> &out) {
    for (QSGNode *c = n->firstChild(); c; c = c->nextSibling()) {
        if (auto *rn = r->renderableNode(c)) out.insert(c, {rn, rn->boundingRectMax(), rn->isDirty()});
        collect(c, r, out);
    }
}
void settle(QSGNode *n, QSGAbstractSoftwareRenderer *r, const QHash<QSGNode *, Seen> &before) {
    for (QSGNode *c = n->firstChild(); c; c = c->nextSibling()) {
        const auto it = before.constFind(c);
        if (it != before.constEnd() && !it->dirty) {
            auto *rn = r->renderableNode(c);
            // The same node, in the same place, that only got marked by the root's setMatrix().
            if (rn == it->renderable && rn->isDirty() && rn->boundingRectMax() == it->rect)
                rn->subtractDirtyRegion(QRegion(it->rect));
        }
        settle(c, r, before);
    }
}
}

QSGNode *FastTextEdit::updatePaintNode(QSGNode *old, UpdatePaintNodeData *data) {
    QSGAbstractSoftwareRenderer *r = nullptr;
    if (m_boost && old && window())
        r = dynamic_cast<QSGAbstractSoftwareRenderer *>(QQuickWindowPrivate::get(window())->renderer);
    if (!r) return QQuickTextEdit::updatePaintNode(old, data);
    QHash<QSGNode *, Seen> before;
    collect(old, r, before);
    QSGNode *node = QQuickTextEdit::updatePaintNode(old, data);
    if (node == old) settle(node, r, before);
    return node;
}
