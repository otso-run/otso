#include "pencanvas.h"
#include <QPainter>
#include <QFile>
#include <QDir>
#include <QFileInfo>
#include <QQuickWindow>
#include <QMouseEvent>
#include <fcntl.h>
#include <unistd.h>
#include <linux/input.h>
#include <sys/ioctl.h>

static QString findPenDevice() {
    // /proc/bus/input/devices lists "N: Name=..." then "H: Handlers=... eventN"
    QFile f("/proc/bus/input/devices");
    if (!f.open(QIODevice::ReadOnly)) return QStringLiteral("/dev/input/event1");
    bool wacom = false;
    for (const QByteArray &line : f.readAll().split('\n')) {
        if (line.startsWith("N:")) wacom = line.contains("Wacom");
        if (wacom && line.startsWith("H:")) {
            for (const QByteArray &tok : line.split(' '))
                if (tok.startsWith("event")) return "/dev/input/" + QString::fromLatin1(tok.trimmed());
        }
    }
    return QStringLiteral("/dev/input/event1");
}

PenCanvas::PenCanvas(QQuickItem *parent) : QQuickPaintedItem(parent) {
    setAcceptedMouseButtons(Qt::LeftButton);
    const QString dev = findPenDevice();
    m_fd = ::open(dev.toLocal8Bit().constData(), O_RDONLY | O_NONBLOCK);
    if (m_fd < 0) { m_status = "No pen found (" + dev + ")"; return; }
    input_absinfo info{};
    if (ioctl(m_fd, EVIOCGABS(ABS_X), &info) == 0 && info.maximum > 0) m_maxX = info.maximum;
    if (ioctl(m_fd, EVIOCGABS(ABS_Y), &info) == 0 && info.maximum > 0) m_maxY = info.maximum;
    if (ioctl(m_fd, EVIOCGABS(ABS_PRESSURE), &info) == 0 && info.maximum > 0) m_maxP = info.maximum;
    setAcceptedMouseButtons(Qt::LeftButton);
    m_notifier = new QSocketNotifier(m_fd, QSocketNotifier::Read, this);
    connect(m_notifier, &QSocketNotifier::activated, this, &PenCanvas::readEvents);
    m_status = QString("pen: %1 (max x %2, y %3, p %4)").arg(dev).arg(m_maxX).arg(m_maxY).arg(m_maxP);
}

PenCanvas::~PenCanvas() { if (m_fd >= 0) ::close(m_fd); }

void PenCanvas::ensureImage() {
    if (size().toSize().isEmpty()) return;
    // It only grows: the page gets shorter while the on-screen keyboard is up, and that mustn't cut the drawing.
    const QSize s = size().toSize().expandedTo(m_image.size());
    if (m_image.size() == s) return;
    QImage img(s, QImage::Format_Grayscale8);
    img.fill(Qt::white);
    if (!m_image.isNull()) { QPainter p(&img); p.drawImage(0, 0, m_image); }
    m_image = img;
}

// rM2: the digitizer is rotated relative to the portrait screen.
QPointF PenCanvas::toItem(int ax, int ay) const {
    const QQuickWindow *w = window();
    const double sw = w ? w->width() : 1404, sh = w ? w->height() : 1872;
    const double sx = double(ay) / m_maxY * sw;
    const double sy = sh - double(ax) / m_maxX * sh;
    return mapFromScene(QPointF(sx, sy));
}

void PenCanvas::readEvents() {
    input_event ev;
    while (::read(m_fd, &ev, sizeof ev) == sizeof ev) {
        if (ev.type == EV_ABS) {
            if (ev.code == ABS_X) m_ax = ev.value;
            else if (ev.code == ABS_Y) m_ay = ev.value;
            else if (ev.code == ABS_PRESSURE) m_p = ev.value;
        } else if (ev.type == EV_KEY && ev.code == BTN_TOUCH) {
            m_down = ev.value;
        } else if (ev.type == EV_KEY && ev.code == BTN_TOOL_RUBBER) {
            m_rubber = ev.value; // the eraser end of the Marker
        } else if (ev.type == EV_SYN && ev.code == SYN_REPORT) {
            ensureImage();
            const QPointF pt = toItem(m_ax, m_ay);
            m_penSeen.start();
            if (m_down && m_wasDown && !m_image.isNull())
                stroke(m_last, pt, m_rubber ? 28.0 : 1.5 + 4.0 * double(m_p) / m_maxP, m_rubber);
            if (m_down && !m_wasDown) { ++m_strokes; emit statusChanged(); }
            m_last = pt;
            m_wasDown = m_down;
        }
    }
    if (!m_dirty.isEmpty()) { update(m_dirty); m_dirty = QRect(); }
}

void PenCanvas::stroke(QPointF from, QPointF to, double width, bool erase) {
    QPainter p(&m_image);
    p.setRenderHint(QPainter::Antialiasing, false);
    p.setPen(QPen(erase ? Qt::white : Qt::black, width, Qt::SolidLine, Qt::RoundCap));
    p.drawLine(from, to);
    const QRect r = QRectF(from, to).normalized().adjusted(-16, -16, 16, 16).toAlignedRect();
    m_dirty = m_dirty.united(r);
    if (!erase) m_ink = m_ink.united(r);
}

void PenCanvas::mousePressEvent(QMouseEvent *e) {
    if (penNear() || m_down) { e->ignore(); return; }
    ensureImage();
    m_finger = true;
    m_fingerLast = e->position();
    ++m_strokes; emit statusChanged();
    e->accept();
}

void PenCanvas::mouseMoveEvent(QMouseEvent *e) {
    if (!m_finger || m_image.isNull()) return;
    if (penNear()) { m_finger = false; return; }   // the Marker came close: this was a palm
    stroke(m_fingerLast, e->position(), 3.5, false);
    m_fingerLast = e->position();
    update(m_dirty); m_dirty = QRect();
}

void PenCanvas::mouseReleaseEvent(QMouseEvent *e) {
    if (m_finger && e->position() == m_fingerLast && !m_image.isNull()) {   // a tap leaves a dot
        stroke(m_fingerLast, m_fingerLast + QPointF(0.1, 0), 3.5, false);
        update(m_dirty); m_dirty = QRect();
    }
    m_finger = false;
}

void PenCanvas::paint(QPainter *painter) {
    ensureImage();
    painter->drawImage(0, 0, m_image);
}

void PenCanvas::clear() { if (!m_image.isNull()) m_image.fill(Qt::white); m_strokes = 0; m_ink = QRect(); emit statusChanged(); update(); }

// Saves what was drawn, cropped to the ink with a margin, so a small sketch isn't a page of white.
// style "Black on clear": black ink whose opacity is how dark the pen drew, on a transparent background.
// Otherwise (the default, "White on gray"): white lines on a medium gray card, which reads on light and
// dark pages alike and survives Mastodon and Bluesky, which don't take SVG.
bool PenCanvas::savePng(const QString &path, const QString &style) {
    if (m_image.isNull()) return false;
    QDir().mkpath(QFileInfo(path).absolutePath());
    QRect crop = m_ink.isEmpty() ? m_image.rect() : m_ink.adjusted(-24, -24, 24, 24).intersected(m_image.rect());
    const QImage paper = m_image.copy(crop);
    if (style == QLatin1String("Black on clear")) {
        QImage out(paper.size(), QImage::Format_ARGB32);
        for (int y = 0; y < paper.height(); ++y) {
            const uchar *in = paper.constScanLine(y);
            auto *px = reinterpret_cast<QRgb *>(out.scanLine(y));
            for (int x = 0; x < paper.width(); ++x) px[x] = qRgba(0, 0, 0, 255 - in[x]);
        }
        return out.save(path, "PNG");
    }
    QImage out(paper.size(), QImage::Format_Grayscale8);
    for (int y = 0; y < paper.height(); ++y) {
        const uchar *in = paper.constScanLine(y);
        uchar *px = out.scanLine(y);
        for (int x = 0; x < paper.width(); ++x) px[x] = uchar(128 + (127 * (255 - in[x])) / 255);
    }
    return out.save(path, "PNG");
}

// For screenshots and tests on a computer, where there is no pen: draws a line in item coordinates.
void PenCanvas::drawLine(qreal x1, qreal y1, qreal x2, qreal y2) {
    ensureImage();
    if (m_image.isNull()) return;
    QPainter p(&m_image);
    p.setPen(QPen(Qt::black, 4, Qt::SolidLine, Qt::RoundCap));
    p.drawLine(QPointF(x1, y1), QPointF(x2, y2));
    m_ink = m_ink.united(QRectF(QPointF(x1, y1), QPointF(x2, y2)).normalized().adjusted(-4, -4, 4, 4).toAlignedRect());
    ++m_strokes; emit statusChanged(); update();
}
