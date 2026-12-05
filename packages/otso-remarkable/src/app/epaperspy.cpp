#include "epaperspy.h"
#include <QElapsedTimer>
#include <QRegion>
#include <dlfcn.h>

// libqsgepaper calls EPFramebuffer::swapBuffers(const QRegion &, const EPScreenModeMap &,
// QFlags<UpdateFlag>) through its PLT, so a definition in the executable (exported, see
// CMakeLists.txt) is found first. It notes the region and calls the real one. All five
// word-sized arguments are passed through untouched, whatever the real signature's details.
#define OTSO_SWAP_NAME "_ZN13EPFramebuffer11swapBuffersERK7QRegionRK15EPScreenModeMap6QFlagsINS_10UpdateFlagEE"
using Swap = intptr_t (*)(intptr_t, intptr_t, intptr_t, intptr_t, intptr_t);

extern "C" __attribute__((visibility("default"))) intptr_t
otso_swapBuffers(intptr_t self, intptr_t region, intptr_t modes, intptr_t flags, intptr_t extra) __asm__(OTSO_SWAP_NAME);

static thread_local int depth = 0;   // the QRect form may call the QRegion one: count once

static void note(const QRegion &r) {
    for (const QRect &rect : r) SwapStats::pixels += qint64(rect.width()) * rect.height();
    SwapStats::bounds |= r.boundingRect();
    ++SwapStats::swaps;
}

extern "C" intptr_t otso_swapBuffers(intptr_t self, intptr_t region, intptr_t modes, intptr_t flags, intptr_t extra) {
    static const Swap real = reinterpret_cast<Swap>(dlsym(RTLD_NEXT, OTSO_SWAP_NAME));
    if (!real) return 0;
    if (depth) return real(self, region, modes, flags, extra);
    note(*reinterpret_cast<const QRegion *>(region));
    ++depth;
    QElapsedTimer clock;
    clock.start();
    const intptr_t result = real(self, region, modes, flags, extra);
    SwapStats::ns += clock.nsecsElapsed();
    --depth;
    return result;
}

// swapBuffers(QRect, EPScreenMode, QFlags<UpdateFlag>): on 32-bit ARM the QRect arrives as four
// words after `this`, then the mode and flags. Eight words cover it; they pass through as they came.
#define OTSO_SWAP_RECT_NAME "_ZN13EPFramebuffer11swapBuffersE5QRect12EPScreenMode6QFlagsINS_10UpdateFlagEE"
using SwapRect = intptr_t (*)(intptr_t, intptr_t, intptr_t, intptr_t, intptr_t, intptr_t, intptr_t, intptr_t);
extern "C" __attribute__((visibility("default"))) intptr_t
otso_swapBuffersRect(intptr_t, intptr_t, intptr_t, intptr_t, intptr_t, intptr_t, intptr_t, intptr_t) __asm__(OTSO_SWAP_RECT_NAME);

extern "C" intptr_t otso_swapBuffersRect(intptr_t a, intptr_t b, intptr_t c, intptr_t d, intptr_t e, intptr_t f, intptr_t g, intptr_t h) {
    static const SwapRect real = reinterpret_cast<SwapRect>(dlsym(RTLD_NEXT, OTSO_SWAP_RECT_NAME));
    if (!real) return 0;
    if (depth || sizeof(intptr_t) != 4) return real(a, b, c, d, e, f, g, h);
    note(QRegion(QRect(QPoint(int(b), int(c)), QPoint(int(d), int(e)))));   // QRect keeps x1, y1, x2, y2
    ++depth;
    QElapsedTimer clock;
    clock.start();
    const intptr_t result = real(a, b, c, d, e, f, g, h);
    SwapStats::ns += clock.nsecsElapsed();
    --depth;
    return result;
}
