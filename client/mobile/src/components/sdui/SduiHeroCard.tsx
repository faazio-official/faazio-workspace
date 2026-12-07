import React, { memo } from 'react';
import { Image, ImageBackground, Pressable, StyleSheet, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { hs, ms, vs } from '@/utils/responsive';
import { neutral, parentRamp } from '@/theme/brandTokens';
import { RADIUS } from '@/theme/tokens';
import type { SduiWidget } from '@/services/api/sduiLayout';
import { heroExpired, resolveHeroTarget } from './heroResolver';

interface Props {
  widget: SduiWidget;
  /** Server-adjusted epoch millis — never the device clock. */
  now: number;
  onPress: (widget: SduiWidget) => void;
  /** Drop the poster's top gap so it sits flush under the header. */
  flushTop?: boolean;
}

function mmss(remainingMs: number): string {
  const total = Math.max(0, Math.floor(remainingMs / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * The hero frame: one shape for every banner surface. Super-admin **Banners** crops and uploads every
 * poster into this exact frame (the portal's `POSTER_ASPECT`), so the app draws 7:2 whatever a stored
 * payload still declares — a layout published before the 7:2 crop cannot give one surface a
 * different band height from another.
 */
export const HERO_FRAME_RATIO = 7 / 2;

/**
 * SDUI promo hero (schema 1.2, `HERO_PROMO_BANNER`). One poster, full-bleed edge to edge, with the
 * authored copy over it and one action. It renders for every banner surface (Home, Mart, Food,
 * Pharma), so nothing here is sub-app specific.
 *
 * A widget is tappable only when its deep link resolves to a route the app can
 * honour; anything else renders the copy with no button rather than a dead CTA.
 * Expiry is judged against the server clock, so a changed device time cannot
 * keep an ended offer on screen.
 */
const SduiHeroCard = memo(function SduiHeroCard({ widget, now, onPress, flushTop }: Props) {
  const copy = widget.copy ?? {};
  const target = resolveHeroTarget(widget);
  const expired = heroExpired(widget, now);
  const endMs = widget.schedule ? Date.parse(widget.schedule.expires_at_utc) : NaN;
  /**
   * Art-only poster: artwork carries the copy, so no scrim, copy column or CTA.
   *
   * A `heroCarousel` banner is strictly image-only by contract: its poster is never overlaid with a
   * headline, subtitle, countdown ("Ends in") or an "Offer ended" scrim, whatever a stored seat
   * still declares — the same rule the Super Admin preview renders under.
   */
  const artOnly =
    Boolean(widget.media?.url) &&
    (widget.seat === 'heroCarousel' ||
      (!copy.eyebrow && !copy.headline && !copy.body && !copy.code));
  const showTimer = !artOnly && !Number.isNaN(endMs) && !expired;
  /** One frame for every surface — the poster is cropped to it upstream, never the frame to the poster. */
  const frameRatio = HERO_FRAME_RATIO;

  const body = (
    <View style={styles.content}>
      {copy.eyebrow ? (
        <AppText style={styles.eyebrow} numberOfLines={1}>
          {copy.eyebrow}
        </AppText>
      ) : null}
      {copy.headline ? (
        <AppText style={styles.headline} numberOfLines={2}>
          {copy.headline}
        </AppText>
      ) : null}
      {copy.body ? (
        <AppText style={styles.body} numberOfLines={2}>
          {copy.body}
        </AppText>
      ) : null}
      {copy.code ? (
        <View style={styles.codeRow}>
          {copy.code_label ? <AppText style={styles.codeLabel}>{copy.code_label}</AppText> : null}
          <AppText style={styles.code}>{copy.code}</AppText>
        </View>
      ) : null}
      {target ? (
        <View style={styles.cta}>
          <AppText style={styles.ctaLabel}>{copy.cta ?? 'Explore'}</AppText>
          <ChevronRight size={ms(14)} color="#FFFFFF" strokeWidth={2.5} />
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={[styles.wrap, flushTop && styles.wrapFlush]}>
      <Pressable
        onPress={() => onPress(widget)}
        disabled={expired || !target}
        accessibilityRole={target ? 'button' : 'image'}
        accessibilityLabel={
          copy.headline
            ? `${copy.headline}${copy.code ? `, code ${copy.code}` : ''}`
            : 'Promotion'
        }
        accessibilityState={{ disabled: expired || !target }}
        style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
      >
        {artOnly ? (
          <Image
            source={{ uri: widget.media!.url! }}
            style={[styles.artOnly, { aspectRatio: frameRatio }]}
            resizeMode="cover"
          />
        ) : widget.media?.url ? (
          <ImageBackground
            source={{ uri: widget.media.url }}
            style={[styles.card, { aspectRatio: frameRatio }]}
            resizeMode="cover"
          >
            <View style={styles.scrim}>{body}</View>
          </ImageBackground>
        ) : (
          <View style={[styles.card, styles.plain]}>{body}</View>
        )}

        {showTimer ? (
          <View style={styles.timer}>
            <AppText style={styles.timerText}>Ends in {mmss(endMs - now)}</AppText>
          </View>
        ) : null}

        {expired ? (
          <View style={styles.overlay}>
            <AppText style={styles.overlayText}>Offer ended</AppText>
          </View>
        ) : null}
      </Pressable>
    </View>
  );
});

export default SduiHeroCard;

const styles = StyleSheet.create({
  wrap: { paddingTop: vs(8) },
  wrapFlush: { paddingTop: 0 },
  card: {
    overflow: 'hidden',
    backgroundColor: neutral.ink,
    borderBottomLeftRadius: RADIUS.xl,
    borderBottomRightRadius: RADIUS.xl,
  },
  cardPressed: { opacity: 0.92 },
  artOnly: { width: '100%', aspectRatio: HERO_FRAME_RATIO, backgroundColor: neutral.ink },
  /** No poster: the copy column is the frame, so it keeps the band's stated minimum height. */
  plain: { backgroundColor: parentRamp.deep, minHeight: vs(168) },
  /** Copy sits on the bottom of the authored frame instead of stretching it. */
  scrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.52)',
  },
  content: {
    paddingVertical: vs(14),
    paddingHorizontal: hs(18),
    gap: vs(4),
  },
  eyebrow: {
    fontSize: ms(11),
    fontWeight: '600',
    letterSpacing: 0.2,
    color: 'rgba(255,255,255,0.82)',
  },
  headline: {
    fontSize: ms(20),
    lineHeight: vs(26),
    fontWeight: '700',
    color: '#FFFFFF',
  },
  body: { fontSize: ms(12), lineHeight: vs(17), color: 'rgba(255,255,255,0.86)' },
  codeRow: { flexDirection: 'row', alignItems: 'center', gap: hs(6), marginTop: vs(4) },
  codeLabel: { fontSize: ms(10), color: 'rgba(255,255,255,0.72)' },
  code: {
    fontSize: ms(11),
    fontWeight: '700',
    letterSpacing: 0.4,
    color: '#FFFFFF',
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderRadius: ms(6),
    paddingHorizontal: hs(8),
    paddingVertical: vs(2),
    overflow: 'hidden',
  },
  cta: {
    marginTop: vs(8),
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(2),
    backgroundColor: parentRamp.base,
    paddingHorizontal: hs(14),
    paddingVertical: vs(8),
    borderRadius: ms(8),
    minHeight: vs(36),
  },
  ctaLabel: { fontSize: ms(13), fontWeight: '600', color: '#FFFFFF' },
  timer: {
    position: 'absolute',
    top: vs(10),
    right: hs(10),
    backgroundColor: 'rgba(15,23,42,0.72)',
    paddingHorizontal: hs(8),
    paddingVertical: vs(3),
    borderRadius: ms(6),
  },
  timerText: {
    fontSize: ms(10),
    fontWeight: '600',
    color: '#FFFFFF',
    fontVariant: ['tabular-nums'],
  },
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(15,23,42,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlayText: {
    color: '#FFFFFF',
    fontSize: ms(13),
    fontWeight: '600',
  },
});
