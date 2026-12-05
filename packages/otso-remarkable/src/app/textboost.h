#pragma once
#include <QQmlEngine>
#include <private/qquicktextedit_p.h>

// A TextEdit that redraws only what a keystroke changed, for the tablet's software renderer.
//
// Qt's TextEdit (6.10) costs a full redraw of the text on every key, for two reasons:
//  1. q_textChanged() marks every text node dirty, so every block's node is rebuilt.
//  2. updatePaintNode() always calls setMatrix() on its root node, and the software renderer
//     answers a matrix change by marking everything under that node dirty, moved or not.
// On the reMarkable that is 50 to 110 ms of painting per key. FastTextEdit replaces the
// textChanged handler with one that leaves the dirty marking to q_contentsChange() (which marks
// only the edited block), and after each updatePaintNode() clears the dirty mark from nodes that
// neither moved nor changed. When an edit moves the blocks below it (a new block, or a block that
// grows or shrinks a line), the whole document is redone as before.
class FastTextEdit : public QQuickTextEdit {
    Q_OBJECT
    QML_ELEMENT
public:
    explicit FastTextEdit(QQuickItem *parent = nullptr);
protected:
    QSGNode *updatePaintNode(QSGNode *old, UpdatePaintNodeData *data) override;
private Q_SLOTS:
    void textChanged();
private:
    bool m_boost = false;
    int m_blocks = -1;
    qreal m_height = -1;
};
