import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import {
  CalendarDays,
  CheckCircle2,
  MapPin,
  ScanFace,
  ShieldAlert,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react-native';
import AppText from '@/components/AppText';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { deliveryNavigationRef } from '@/features/delivery-partner/navigationRef';
import { toggleDeliveryOnline } from '@/features/delivery-partner/availability';
import type { GoOnlineResponse } from '@/services/api/GatewayClient';
import { useGoOnlineGateStore } from '../goOnlineGateStore';
import { useCockpitColors } from '../theme/themeStore';
import { CT_RADIUS, CT_TYPE } from '../theme/tokens';
import { hs, ms, vs } from '@/utils/responsive';

function go(route: string, params?: Record<string, unknown>) {
  if (!deliveryNavigationRef.isReady()) return;
  deliveryNavigationRef.navigate({ name: route, params } as never);
}

/** Grey rounded audio player bar — only rendered when the server supplies a real audio URL. */
function AudioBar({ url }: { url: string }) {
  const C = useCockpitColors();
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const soundRef = useRef<{ stop: () => void; play: (cb?: (ok: boolean) => void) => void; release: () => void; setVolume: (v: number) => void } | null>(null);

  useEffect(() => {
    return () => {
      try {
        soundRef.current?.stop();
        soundRef.current?.release();
      } catch {
        // Ignore native player teardown errors.
      }
      soundRef.current = null;
    };
  }, []);

  const togglePlay = useCallback(() => {
    if (playing) {
      try {
        soundRef.current?.stop();
      } catch {
        // ignore
      }
      setPlaying(false);
      return;
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const Sound = require('react-native-sound') as typeof import('react-native-sound');
      Sound.setCategory?.('Playback');
      const s = new Sound(url, undefined, (err) => {
        if (err) return;
        s.setVolume(muted ? 0 : 1);
        s.play(() => setPlaying(false));
      });
      soundRef.current = s as never;
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
  }, [muted, playing, url]);

  return (
    <View style={[styles.audioBar, { backgroundColor: C.canvas }]}>
      <Pressable onPress={togglePlay} style={[styles.playCircle, { backgroundColor: C.ink }]} accessibilityLabel={playing ? 'Pause audio' : 'Play audio'}>
        <AppText style={{ color: C.onInk, fontSize: ms(12) }}>{playing ? '❚❚' : '▶'}</AppText>
      </Pressable>
      <View style={styles.waveform}>
        {[10, 18, 12, 22, 14, 20, 10, 16, 12, 20, 14, 18].map((h, i) => (
          <View key={i} style={[styles.waveBar, { height: vs(h), backgroundColor: C.inkMuted }]} />
        ))}
      </View>
      <Pressable
        onPress={() => {
          const next = !muted;
          setMuted(next);
          try {
            soundRef.current?.setVolume(next ? 0 : 1);
          } catch {
            // ignore
          }
        }}
        accessibilityLabel={muted ? 'Unmute audio' : 'Mute audio'}
        style={styles.muteBtn}
      >
        {muted ? <VolumeX size={ms(18)} color={C.inkMuted} /> : <Volume2 size={ms(18)} color={C.inkMuted} />}
      </Pressable>
    </View>
  );
}

/** Pop-up #1 — NO_ACTIVE_GIG. */
function NoActiveGigSheet({
  gate,
  onClose,
}: {
  gate: GoOnlineResponse;
  onClose: () => void;
}) {
  const C = useCockpitColors();
  return (
    <View style={styles.body}>
      <Pressable onPress={onClose} style={styles.closeBtn} accessibilityLabel="Close">
        <X size={ms(20)} color={C.inkMuted} />
      </Pressable>
      <View style={[styles.iconCircle, { backgroundColor: C.brandSoft }]}>
        <CalendarDays size={ms(28)} color={C.brand} strokeWidth={2} />
      </View>
      <AppText style={[styles.title, { color: C.ink }]}>Book Gigs to keep working and go online</AppText>
      <AppText style={[styles.message, { color: C.inkMuted }]}>
        {gate.message || 'You have no active gig right now. Pick a slot in Gigs, then go online.'}
      </AppText>
      {gate.audioUrl ? <AudioBar url={gate.audioUrl} /> : null}
      <Pressable
        onPress={() => {
          onClose();
          go('Gigs');
        }}
        style={[styles.cta, { backgroundColor: C.success }]}
        accessibilityRole="button"
      >
        <AppText style={[CT_TYPE.strong, { color: C.onBrand, fontSize: ms(15) }]}>Book gigs</AppText>
      </Pressable>
    </View>
  );
}

/** Pop-up #2 — an active booked gig is starting now. */
function ActiveGigSheet({ timeLabel, onClose }: { timeLabel: string; onClose: () => void }) {
  const C = useCockpitColors();
  const [busy, setBusy] = useState(false);
  const goOnline = async () => {
    setBusy(true);
    try {
      onClose();
      await toggleDeliveryOnline(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.body}>
      <View style={styles.activeTopRow}>
        <AppText style={[CT_TYPE.title, { color: C.ink }]}>Go online</AppText>
        <Pressable onPress={onClose} style={styles.closeBtnStatic} accessibilityLabel="Close">
          <X size={ms(20)} color={C.inkMuted} />
        </Pressable>
      </View>
      <View style={styles.activeHero}>
        <View style={styles.activeHeroLeft}>
          <AppText style={[styles.activeHeadline, { color: C.brand }]}>Go online now!</AppText>
          <AppText style={[CT_TYPE.label, { color: C.ink }]}>Gig has started</AppText>
        </View>
        <View style={[styles.iconCircle, { backgroundColor: C.brandSoft, marginBottom: 0 }]}>
          <CheckCircle2 size={ms(30)} color={C.brand} />
        </View>
      </View>
      <View style={[styles.clockRow, { backgroundColor: C.canvas }]}>
        <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>Gig time: {timeLabel}</AppText>
      </View>
      <Pressable
        onPress={() => void goOnline()}
        disabled={busy}
        style={[styles.cta, { backgroundColor: C.ink, opacity: busy ? 0.7 : 1 }]}
        accessibilityRole="button"
      >
        <AppText style={[CT_TYPE.strong, { color: C.onInk, fontSize: ms(15) }]}>Go online</AppText>
      </Pressable>
    </View>
  );
}

/** Pop-up #3 — OUTSIDE_GEOFENCE / FACE_CHECK_REQUIRED / SUSPENDED. */
function BlockedSheet({ gate, onClose }: { gate: GoOnlineResponse; onClose: () => void }) {
  const C = useCockpitColors();

  const Icon =
    gate.status === 'OUTSIDE_GEOFENCE'
      ? MapPin
      : gate.status === 'FACE_CHECK_REQUIRED'
        ? ScanFace
        : ShieldAlert;

  const distance =
    gate.status === 'OUTSIDE_GEOFENCE' && typeof gate.distanceKm === 'number'
      ? `You are about ${gate.distanceKm.toFixed(1)} km from ${gate.zoneName ?? gate.store?.name ?? 'your zone'}.`
      : '';

  const openMaps = () => {
    const lat = gate.store?.latitude ?? gate.latitude;
    const lng = gate.store?.longitude ?? gate.longitude;
    if (typeof lat === 'number' && typeof lng === 'number') {
      // Hand off to the rider's maps app via the same external navigation path.
      const url = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
      void import('react-native').then(({ Linking }) => Linking.openURL(url));
    }
  };

  const canNavigate = gate.status === 'OUTSIDE_GEOFENCE' && (gate.store?.latitude ?? gate.latitude) != null;

  return (
    <View style={styles.body}>
      <View style={styles.activeTopRow}>
        <AppText style={[CT_TYPE.title, { color: C.ink }]}>You cannot go online!</AppText>
        <Pressable onPress={onClose} style={styles.closeBtnStatic} accessibilityLabel="Close">
          <X size={ms(20)} color={C.inkMuted} />
        </Pressable>
      </View>
      <View style={[styles.iconCircle, { backgroundColor: C.dangerSoft }]}>
        <Icon size={ms(28)} color={C.danger} strokeWidth={2} />
      </View>
      <AppText style={[styles.message, { color: C.inkMuted }]}>
        {gate.message || 'This account cannot go online right now.'}
      </AppText>
      {distance ? <AppText style={[CT_TYPE.label, { color: C.ink, marginBottom: vs(12) }]}>{distance}</AppText> : null}

      {canNavigate ? (
        <Pressable onPress={openMaps} style={[styles.outlineCta, { backgroundColor: C.brandSoft }]} accessibilityRole="button">
          <AppText style={[CT_TYPE.strong, { color: C.ink }]}>Navigate to zone/store</AppText>
        </Pressable>
      ) : null}

      {gate.status === 'FACE_CHECK_REQUIRED' ? (
        <Pressable
          onPress={() => {
            onClose();
            go('FaceGate', { mode: 'VERIFY' });
          }}
          style={[styles.cta, { backgroundColor: C.ink }]}
          accessibilityRole="button"
        >
          <AppText style={[CT_TYPE.strong, { color: C.onInk, fontSize: ms(15) }]}>Verify face</AppText>
        </Pressable>
      ) : null}

      {gate.status === 'SUSPENDED' ? (
        <Pressable
          onPress={() => {
            onClose();
            go('Support');
          }}
          style={[styles.cta, { backgroundColor: C.ink }]}
          accessibilityRole="button"
        >
          <AppText style={[CT_TYPE.strong, { color: C.onInk, fontSize: ms(15) }]}>Contact support</AppText>
        </Pressable>
      ) : null}

      <Pressable onPress={onClose} style={[styles.cta, { backgroundColor: C.ink }]} accessibilityRole="button">
        <AppText style={[CT_TYPE.strong, { color: C.onInk, fontSize: ms(15) }]}>Okay</AppText>
      </Pressable>
    </View>
  );
}

/**
 * Edge-to-edge bottom-sheet pop-ups for: (1) NO_ACTIVE_GIG, (2) active booked gig, and (3) every
 * other non-READY go-online outcome. The store is written by `toggleDeliveryOnline`; this sheet
 * only renders the right pop-up and performs recovery actions.
 */
export function GoOnlineGateSheet() {
  const gate = useGoOnlineGateStore((s) => s.gate);
  const clearGate = useGoOnlineGateStore((s) => s.clearGate);
  const activeGigPrompt = useGoOnlineGateStore((s) => s.activeGigPrompt);
  const clearActiveGigPrompt = useGoOnlineGateStore((s) => s.clearActiveGigPrompt);

  const visible = Boolean(activeGigPrompt) || Boolean(gate);
  const onClose = () => {
    if (activeGigPrompt) clearActiveGigPrompt();
    if (gate) clearGate();
  };

  return (
    <SlideUpSheet visible={visible} onRequestClose={onClose} padded={false}>
      {activeGigPrompt ? (
        <ActiveGigSheet timeLabel={activeGigPrompt} onClose={onClose} />
      ) : gate ? (
        gate.status === 'NO_ACTIVE_GIG' ? (
          <NoActiveGigSheet gate={gate} onClose={onClose} />
        ) : (
          <BlockedSheet gate={gate} onClose={onClose} />
        )
      ) : null}
    </SlideUpSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: hs(20),
    paddingTop: vs(12),
    paddingBottom: vs(20),
  },
  closeBtn: { position: 'absolute', top: vs(4), right: hs(12), padding: hs(8), zIndex: 2 },
  closeBtnStatic: { padding: hs(6) },
  activeTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: vs(8) },
  iconCircle: {
    width: ms(64),
    height: ms(64),
    borderRadius: ms(32),
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    marginBottom: vs(14),
  },
  title: { ...CT_TYPE.title, fontSize: ms(19), textAlign: 'center', marginBottom: vs(8), paddingHorizontal: hs(24) },
  message: { ...CT_TYPE.body, textAlign: 'center', marginBottom: vs(16) },
  audioBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    borderRadius: CT_RADIUS.pill,
    paddingHorizontal: hs(10),
    paddingVertical: vs(8),
    marginBottom: vs(16),
  },
  playCircle: { width: ms(34), height: ms(34), borderRadius: ms(17), alignItems: 'center', justifyContent: 'center' },
  waveform: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: hs(3), height: vs(24) },
  waveBar: { width: ms(2.5), borderRadius: ms(2) },
  muteBtn: { padding: hs(4) },
  cta: {
    alignSelf: 'stretch',
    alignItems: 'center',
    borderRadius: CT_RADIUS.sm,
    paddingVertical: vs(14),
    marginTop: vs(8),
  },
  outlineCta: {
    alignSelf: 'stretch',
    alignItems: 'center',
    borderRadius: CT_RADIUS.sm,
    paddingVertical: vs(13),
    marginBottom: vs(6),
  },
  activeHero: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: vs(12),
  },
  activeHeroLeft: { flex: 1, gap: vs(4) },
  activeHeadline: { ...CT_TYPE.hero, fontSize: ms(28) },
  clockRow: {
    borderRadius: CT_RADIUS.sm,
    paddingHorizontal: hs(12),
    paddingVertical: vs(10),
    marginBottom: vs(8),
  },
});
