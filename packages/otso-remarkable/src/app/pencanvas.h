#pragma once
#include <QQuickPaintedItem>
#include <QImage>
#include <QSocketNotifier>
#include <QElapsedTimer>
#include <qqml.h>

// Reads the Wacom pen straight from evdev (epaper-qpa doesn't deliver pen events)
// and draws strokes into an image the scene graph shows.
class PenCanvas : public QQuickPaintedItem {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(QString status READ status NOTIFY statusChanged)
    Q_PROPERTY(int strokes READ strokes NOTIFY statusChanged)
public:
    explicit PenCanvas(QQuickItem *parent = nullptr);
    ~PenCanvas() override;
    void paint(QPainter *painter) override;
    QString status() const { return m_status; }
    int strokes() const { return m_strokes; }
    Q_INVOKABLE void clear();
    Q_INVOKABLE bool savePng(const QString &path, const QString &style = QString());
    Q_INVOKABLE void drawLine(qreal x1, qreal y1, qreal x2, qreal y2);
signals:
    void statusChanged();
protected:
    // A finger draws too (Qt delivers touch as mouse events), except while the Marker is near, so a
    // resting palm doesn't draw.
    void mousePressEvent(QMouseEvent *e) override;
    void mouseMoveEvent(QMouseEvent *e) override;
    void mouseReleaseEvent(QMouseEvent *e) override;
private slots:
    void readEvents();
private:
    void ensureImage();
    void stroke(QPointF from, QPointF to, double width, bool erase);
    bool penNear() const { return m_penSeen.isValid() && m_penSeen.elapsed() < 1500; }
    QPointF toItem(int ax, int ay) const;
    int m_fd = -1;
    QSocketNotifier *m_notifier = nullptr;
    QImage m_image;
    int m_maxX = 20967, m_maxY = 15725, m_maxP = 4095;
    int m_ax = 0, m_ay = 0, m_p = 0;
    bool m_down = false, m_wasDown = false, m_rubber = false;
    QRect m_ink;
    QPointF m_last;
    QString m_status;
    int m_strokes = 0;
    QRect m_dirty;
    QElapsedTimer m_penSeen;
    bool m_finger = false;
    QPointF m_fingerLast;
};
