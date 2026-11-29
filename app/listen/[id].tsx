import * as Speech from "expo-speech";
import { Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Button, Chip, EmptyState, Icon, type IconName } from "@/components/ui";
import { PromptSheet } from "@/components/PromptSheet";
import { getDocumentText } from "@/db/contentIndex";
import { getMeta, setMeta } from "@/db/database";
import { getDocument } from "@/db/documents";
import { addSession } from "@/db/reading";
import { clampPosition, speechSegments } from "@/lib/speechSegments";
import { docTitle } from "@/lib/title";
import { scanner } from "@/native/scanner";
import { notifyLibraryChanged } from "@/state/store";
import { spacing, type, useTheme } from "@/theme";
import type { DocumentRecord } from "@/types/document";

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const MIN_SESSION_MS = 30_000;

export default function ListenScreen() {
  const { id, page } = useLocalSearchParams<{ id: string; page?: string }>();
  return <ListenSession key={id + ":" + (page ?? "")} id={Number(id)} startPage={page} />;
}

function ListenSession({ id, startPage }: { id: number; startPage?: string }) {
  const t = useTheme();
  const [doc, setDoc] = useState<DocumentRecord | null>(null);
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const [index, setIndex] = useState(0);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [wordOffset, setWordOffset] = useState(0);
  const resumeOffset = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [pitch, setPitch] = useState(1);
  const [voices, setVoices] = useState<Speech.Voice[]>([]);
  const [voice, setVoice] = useState<string>();
  const [jumping, setJumping] = useState(false);
  const [voicePicker, setVoicePicker] = useState(false);
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepUntil, setSleepUntil] = useState<number | null>(null);
  const chunks = useMemo(() => speechSegments(text), [text]);
  const list = useRef<FlatList<string>>(null);
  const generation = useRef(0);
  const seekWidth = useRef(1);
  const listenedMs = useRef(0);
  const playingSince = useRef<number | null>(null);
  const savedIndex = useRef(0);
  const continuePage = useRef(false);
  const docRef = useRef<DocumentRecord | null>(null);
  const isPdf = doc?.extension.toLowerCase() === "pdf";
  const key = doc ? "listen:" + doc.id + ":" + doc.modifiedAt + ":" + doc.size : null;

  function markStopped() {
    if (playingSince.current !== null) listenedMs.current += Date.now() - playingSince.current;
    playingSince.current = null;
  }

  useEffect(() => {
    let alive = true;
    void Speech.getAvailableVoicesAsync()
      .then((all) => alive && setVoices(all))
      .catch(() => undefined);
    void (async () => {
      try {
        const d = await getDocument(id);
        if (!alive) return;
        if (!d) throw new Error("Document not found");
        const raw = await getMeta("listen:" + d.id + ":" + d.modifiedAt + ":" + d.size);
        if (!alive) return;
        let saved = { page: 0, index: 0, offset: 0 };
        if (raw) {
          try {
            saved = JSON.parse(raw) ?? saved;
          } catch {
            // Ignore invalid legacy position.
          }
        }
        const explicit = startPage !== undefined;
        const initial = explicit ? Number(startPage) : Number(saved.page);
        savedIndex.current = explicit ? 0 : Number(saved.index);
        resumeOffset.current = explicit ? 0 : Math.max(0, Number(saved.offset) || 0);
        setWordOffset(resumeOffset.current);
        setPage(Number.isFinite(initial) ? Math.max(0, Math.trunc(initial)) : 0);
        setPageCount(Math.max(1, d.pageCount ?? 1));
        docRef.current = d;
        setDoc(d);
      } catch {
        if (alive) {
          setError("Couldn't open this document.");
          setLoading(false);
        }
      }
    })();
    return () => {
      alive = false;
      generation.current++;
      void Speech.stop();
      markStopped();
      const d = docRef.current;
      if (d && listenedMs.current >= MIN_SESSION_MS) {
        void addSession({
          documentId: d.id,
          documentName: docTitle(d),
          startedAt: Date.now() - listenedMs.current,
          durationMs: listenedMs.current,
          source: "listen",
        })
          .then(notifyLibraryChanged)
          .catch(() => undefined);
      }
    };
  }, [id, startPage]);

  useEffect(() => {
    if (!doc) return;
    let alive = true;
    setLoading(true);
    setReady(false);
    setError(null);
    setText("");
    void (async () => {
      try {
        let extracted: string;
        if (isPdf) {
          const result = await scanner().extractPdfPage(doc.uri, page, true);
          if (!alive) return;
          if (result.pages !== null) setPageCount(Math.max(1, result.pages));
          if (result.pages !== null && page >= result.pages && result.pages > 0) {
            setPage(result.pages - 1);
            return;
          }
          if (result.status === "error") throw new Error("Page extraction failed");
          extracted = result.text;
        } else {
          const result = await scanner().extractText(doc.uri, doc.extension, 2_000_000, 0);
          if (!alive) return;
          extracted = result.status === "ok" ? result.text : ((await getDocumentText(doc.id)) ?? "");
        }
        if (!alive) return;
        const count = speechSegments(extracted).length;
        setIndex(clampPosition(savedIndex.current, count));
        savedIndex.current = 0;
        setText(extracted);
        setReady(true);
        if (continuePage.current && count) setPlaying(true);
        continuePage.current = false;
      } catch {
        if (alive) {
          setError("Couldn't extract text. Try again or choose another page.");
          continuePage.current = false;
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [doc, isPdf, page, attempt]);

  useEffect(() => {
    if (!key || !ready || loading) return;
    const value = JSON.stringify({ page, index, offset: wordOffset });
    const timer = setTimeout(() => void setMeta(key, value).catch(() => undefined), 300);
    return () => {
      clearTimeout(timer);
      void setMeta(key, value).catch(() => undefined);
    };
  }, [key, ready, loading, page, index, wordOffset]);

  useEffect(() => {
    if (!playing || !ready || loading || !chunks[index]) return;
    const gen = ++generation.current;
    void (async () => {
      await Speech.stop();
      if (gen !== generation.current) return;
      playingSince.current ??= Date.now();
      const sentence = chunks[index];
      const offset = Math.min(Math.max(0, resumeOffset.current), Math.max(0, sentence.length - 1));
      Speech.speak(sentence.slice(offset), {
        rate,
        pitch,
        voice,
        onBoundary: (event: { charIndex: number }) => {
          if (gen !== generation.current || !Number.isFinite(event.charIndex)) return;
          resumeOffset.current = Math.min(sentence.length - 1, Math.max(0, offset + event.charIndex));
          setWordOffset(resumeOffset.current);
        },
        onDone: () => {
          if (gen !== generation.current) return;
          resumeOffset.current = 0;
          setWordOffset(0);
          if (index + 1 < chunks.length) setIndex(index + 1);
          else {
            markStopped();
            setPlaying(false);
            if (isPdf && page + 1 < pageCount) {
              setReady(false);
              continuePage.current = true;
              setPage((p) => p + 1);
            }
          }
        },
        onError: () => {
          if (gen !== generation.current) return;
          markStopped();
          setPlaying(false);
          setError("Speech failed. Try another installed voice.");
        },
      });
    })().catch(() => {
      if (gen !== generation.current) return;
      markStopped();
      setPlaying(false);
      setError("Speech could not start.");
    });
    return () => {
      generation.current++;
      void Speech.stop();
    };
  }, [playing, ready, loading, index, chunks, rate, pitch, voice, isPdf, page, pageCount]);

  useEffect(() => {
    if (chunks.length && index < chunks.length) list.current?.scrollToIndex({ index, animated: true, viewPosition: 0.3 });
  }, [index, chunks]);

  const stop = () => {
    markStopped();
    generation.current++;
    setPlaying(false);
    void Speech.stop();
  };
  useEffect(() => {
    if (!sleepUntil) return;
    const timer = setTimeout(
      () => {
        markStopped();
        generation.current++;
        setPlaying(false);
        continuePage.current = false;
        void Speech.stop();
        setSleepUntil(null);
        setSleepMinutes(0);
      },
      Math.max(0, sleepUntil - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [sleepUntil]);

  const goPage = (value: number) => {
    if (!Number.isFinite(value)) return;
    stop();
    continuePage.current = false;
    savedIndex.current = 0;
    resumeOffset.current = 0;
    setWordOffset(0);
    setReady(false);
    const target = clampPosition(value, pageCount);
    if (target === page) setAttempt((n) => n + 1);
    else setPage(target);
  };
  const go = (value: number) => {
    const target = clampPosition(value, chunks.length);
    if (target !== index) {
      resumeOffset.current = 0;
      setWordOffset(0);
      setIndex(target);
    }
  };
  const seek = (x: number) => go(Math.floor((x / Math.max(1, seekWidth.current)) * chunks.length));
  const control = (icon: IconName, label: string, onPress: () => void, big = false) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={[big ? styles.big : styles.small, { backgroundColor: big ? t.primary : t.surfaceAlt }]}
    >
      <Icon name={icon} size={big ? 34 : 24} color={big ? t.onPrimary : t.text} />
    </Pressable>
  );

  if (!doc && loading) return <ActivityIndicator style={{ marginTop: 64 }} color={t.primary} />;
  if (!doc) return <EmptyState icon="file-alert-outline" title="Document unavailable" message={error ?? "Document not found"} />;

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ title: docTitle(doc) }} />
      <View style={styles.heading}>
        <Text style={[type.smallStrong, { color: t.primary }]}>READ ALOUD</Text>
        <Text style={[type.small, { color: t.textMuted }]}>
          {isPdf ? "Page " + (page + 1) + " of " + pageCount + " · " : ""}
          Sentence {chunks.length ? index + 1 : 0} of {chunks.length}
        </Text>
        {isPdf ? <Button label="Go to page" onPress={() => setJumping(true)} variant="ghost" /> : null}
      </View>
      {loading ? (
        <ActivityIndicator style={{ flex: 1 }} color={t.primary} />
      ) : chunks.length ? (
        <FlatList
          ref={list}
          data={chunks}
          keyExtractor={(_, i) => String(i)}
          contentContainerStyle={{ padding: spacing.lg }}
          onScrollToIndexFailed={({ index: target, averageItemLength }) =>
            list.current?.scrollToOffset({ offset: target * averageItemLength, animated: false })
          }
          renderItem={({ item, index: i }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={"Read from sentence " + (i + 1)}
              accessibilityState={{ selected: i === index }}
              onPress={() => {
                go(i);
                setPlaying(true);
              }}
              style={[styles.sentence, { backgroundColor: i === index ? t.surfaceAlt : "transparent" }]}
            >
              <Text style={[type.body, { color: i === index ? t.primary : t.text, lineHeight: 27 }]}>
                {i === index && wordOffset > 0 ? (
                  <>
                    <Text style={{ color: t.textMuted }}>{item.slice(0, wordOffset)}</Text>
                    {item.slice(wordOffset)}
                  </>
                ) : (
                  item
                )}
              </Text>
            </Pressable>
          )}
        />
      ) : (
        <View style={{ flex: 1 }}>
          <EmptyState
            icon="text-box-remove-outline"
            title="No readable text"
            message={error ?? "This page has no recognized text."}
          >
            <Button label="Retry extraction" onPress={() => setAttempt((n) => n + 1)} />
          </EmptyState>
        </View>
      )}
      {error && chunks.length ? <Text style={{ color: t.danger, paddingHorizontal: spacing.lg }}>{error}</Text> : null}
      <View style={[styles.bar, { borderTopColor: t.border, backgroundColor: t.background }]}>
        <View
          accessibilityRole="adjustable"
          accessibilityLabel="Sentence position"
          accessibilityValue={{ min: 1, max: Math.max(1, chunks.length), now: index + 1 }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={({ nativeEvent }) => go(index + (nativeEvent.actionName === "increment" ? 1 : -1))}
          onLayout={(event) => (seekWidth.current = event.nativeEvent.layout.width)}
          onStartShouldSetResponder={() => true}
          onResponderGrant={(event) => seek(event.nativeEvent.locationX)}
          onResponderMove={(event) => seek(event.nativeEvent.locationX)}
          style={{ height: 28, justifyContent: "center" }}
        >
          <View pointerEvents="none" style={{ height: 5, borderRadius: 4, backgroundColor: t.border }}>
            <View
              style={{
                width: `${chunks.length ? ((index + 1) / chunks.length) * 100 : 0}%`,
                height: 5,
                borderRadius: 4,
                backgroundColor: t.primary,
              }}
            />
          </View>
        </View>
        <View style={styles.controls}>
          {isPdf ? control("chevron-left", "Previous page", () => goPage(page - 1)) : null}
          {control("skip-previous", "Previous sentence", () => go(index - 1))}
          {control(
            playing ? "pause" : "play",
            playing ? "Pause at sentence" : "Play",
            () => (playing ? stop() : chunks.length && setPlaying(true)),
            true,
          )}
          {control("skip-next", "Next sentence", () => go(index + 1))}
          {isPdf ? control("chevron-right", "Next page", () => goPage(page + 1)) : null}
        </View>
        <View style={styles.controls}>
          {SPEEDS.map((speed) => (
            <Chip key={speed} label={speed + "×"} selected={rate === speed} onPress={() => setRate(speed)} />
          ))}
        </View>
        <View style={styles.controls}>
          <Chip label="Lower pitch" selected={pitch === 0.85} onPress={() => setPitch(0.85)} />
          <Chip label="Normal" selected={pitch === 1} onPress={() => setPitch(1)} />
          <Chip label="Higher pitch" selected={pitch === 1.15} onPress={() => setPitch(1.15)} />
        </View>
        <View style={styles.controls}>
          {[0, 15, 30, 60].map((minutes) => (
            <Chip
              key={minutes}
              label={minutes ? `${minutes} min` : "Sleep off"}
              selected={sleepMinutes === minutes}
              onPress={() => {
                setSleepMinutes(minutes);
                setSleepUntil(minutes ? Date.now() + minutes * 60_000 : null);
              }}
            />
          ))}
        </View>
        <Button label="Choose installed voice" onPress={() => setVoicePicker((v) => !v)} variant="ghost" />
        {voicePicker ? (
          <ScrollView style={{ maxHeight: 160 }}>
            <Chip label="System default" selected={!voice} onPress={() => setVoice(undefined)} />
            {voices.map((v) => (
              <Chip
                key={v.identifier}
                label={v.name + " · " + v.language}
                selected={voice === v.identifier}
                onPress={() => setVoice(v.identifier)}
              />
            ))}
          </ScrollView>
        ) : null}
      </View>
      <PromptSheet
        visible={jumping}
        title={"Go to page (1–" + pageCount + ")"}
        initialValue={String(page + 1)}
        confirmLabel="Go"
        onClose={() => setJumping(false)}
        onSubmit={(value) => {
          setJumping(false);
          goPage(Number.parseInt(value, 10) - 1);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.sm },
  sentence: { padding: spacing.md, borderRadius: 10, marginBottom: spacing.sm },
  bar: { padding: spacing.md, gap: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth },
  controls: { flexDirection: "row", alignItems: "center", justifyContent: "center", flexWrap: "wrap", gap: spacing.sm },
  big: { width: 64, height: 64, borderRadius: 32, alignItems: "center", justifyContent: "center" },
  small: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
});
