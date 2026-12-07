#pragma once
#include <QQuickItem>
#include <QStringList>
#include <qqml.h>

// Wraps reMarkable's undocumented EPScreenModeItem (in libqsgepaper.so) so a region of the
// screen can use a faster e-ink refresh. Everything is looked up at runtime; if any step
// fails the item does nothing and `status` says why.
class FastMode : public QQuickItem {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(QString status READ status NOTIFY changed)
    Q_PROPERTY(QStringList modes READ modes NOTIFY changed)
    Q_PROPERTY(QString mode READ mode WRITE setMode NOTIFY changed)
public:
    explicit FastMode(QQuickItem *parent = nullptr);
    QString status() const { return m_status; }
    QStringList modes() const { return m_modes; }
    QString mode() const { return m_mode; }
    void setMode(const QString &m);
signals:
    void changed();
protected:
    void componentComplete() override;
private:
    bool ensureInner();
    QQuickItem *m_inner = nullptr;
    QString m_status = "not started";
    QStringList m_modes;
    QString m_mode;
    bool m_complete = false;
};
