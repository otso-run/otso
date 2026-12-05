#pragma once
#include <QRect>
#include <QtGlobal>

// What reMarkable's renderer sends to the screen: every EPFramebuffer::swapBuffers() call, counted
// so the typing log can say how much of the screen each keystroke redraws and how long the
// screen driver took (its per-pixel work runs on the calling thread, so area costs time).
struct SwapStats {
    static inline int swaps = 0;
    static inline qint64 pixels = 0, ns = 0;
    static inline QRect bounds;
    static void reset() { swaps = 0; pixels = ns = 0; bounds = QRect(); }
};
