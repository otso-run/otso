#pragma once
#include <QQmlEngine>
#include <memory>
#include <private/qquicktextedit_p.h>

class MatrixFilter;

// Counts for the typing log (read and reset by AppController every 40 keys).
struct TextBoostStats {
    static inline int updates = 0, held = 0, moved = 0, added = 0, removed = 0, other = 0;
    static inline qint64 updateNs = 0;
    static void reset() { updates = held = moved = added = removed = other = 0; updateNs = 0; }
};

// A TextEdit that redraws only what a keystroke changed, on the tablet's renderer or Qt's software one.
//
// Qt's TextEdit (6.10) costs a full redraw of the text on every key, for two reasons:
//  1. q_textChanged() marks every text node dirty, so every block's node is rebuilt.
//  2. updatePaintNode() calls setMatrix() on its root node and on every block's node below the
//     edit, moved or not, and a renderer redraws whatever got a matrix change. So the cost grew
//     with the length of the text below the cursor.
// On the reMarkable that is 50 to 110 ms of painting per key. FastTextEdit replaces the
// textChanged handler with one that leaves the dirty marking to q_contentsChange() (which marks
// only the edited block), and during updatePaintNode() stands between the nodes and the window's
// renderer, holding back matrix changes that didn't move anything. (An earlier version cleared
// those marks inside Qt's software renderer, which reMarkable's own renderer doesn't use, so on
// the tablet only half of the fix worked.) When an edit moves the blocks below it (a new block, or a block that
// grows or shrinks a line), the whole document is redone as before.
class FastTextEdit : public QQuickTextEdit {
    Q_OBJECT
    QML_ELEMENT
public:
    explicit FastTextEdit(QQuickItem *parent = nullptr);
    ~FastTextEdit() override;
protected:
    QSGNode *updatePaintNode(QSGNode *old, UpdatePaintNodeData *data) override;
    QSGNode *boostedUpdate(QSGNode *old, UpdatePaintNodeData *data);
private Q_SLOTS:
    void textChanged();
private:
    bool m_boost = false;
    int m_blocks = -1;
    qreal m_height = -1;
    std::unique_ptr<MatrixFilter> m_filter;
};
