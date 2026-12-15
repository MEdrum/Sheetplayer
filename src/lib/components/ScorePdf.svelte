<script lang="ts">
  import { onMount } from "svelte";
  import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";
  import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

  export let url: string;
  export let measure: number;
  export let follow: boolean;

  let document: PDFDocumentProxy | undefined;
  let loading: PDFDocumentLoadingTask | undefined;
  let rendering: RenderTask | undefined;
  let canvas: HTMLCanvasElement;
  let viewport: HTMLDivElement;
  let error = "";
  let page = 1;
  let manualPage = false;
  let lastFollowMeasure: number | undefined;
  let anchors: Record<number, number> = {};
  let sequence = 0;
  let boundaryError = "";
  let boundaryBusy = false;
  const boundaryRequest = new AbortController();

  $: followMeasure(follow && !manualPage, measure, anchors, document?.numPages);
  $: if (document && canvas) void draw(document, page);

  function followMeasure(enabled: boolean, current: number, marks: Record<number, number>, pageCount?: number) {
    if (!enabled) {
      lastFollowMeasure = undefined;
      return;
    }
    if (!pageCount || lastFollowMeasure === current || !Object.keys(marks).length) return;
    lastFollowMeasure = current;
    const match = Object.entries(marks).filter(([number, start]) => Number(number) <= pageCount && start <= current)
      .sort((a, b) => b[1] - a[1] || Number(b[0]) - Number(a[0]))[0];
    if (match) page = Number(match[0]);
  }

  function turnPage(direction: number) {
    manualPage = true;
    page += direction;
  }

  function receiveBoundaries(next: Record<number, number>) {
    if (JSON.stringify(anchors) === JSON.stringify(next)) return;
    lastFollowMeasure = undefined;
    anchors = next;
  }

  async function patchBoundaries(edit: { page: number; measure: number | null } | { initial: Record<number, number> }) {
    const response = await fetch(url + "/boundaries", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify(edit), signal: boundaryRequest.signal
    });
    if (!response.ok) throw new Error("Could not save PDF page starts.");
    return await response.json() as Record<number, number>;
  }

  async function loadBoundaries() {
    if (boundaryBusy) return;
    boundaryBusy = true;
    try {
      const response = await fetch(url + "/boundaries", { signal: boundaryRequest.signal });
      if (!response.ok) throw new Error("Could not load PDF page starts.");
      const saved: Record<number, number> | null = await response.json();
      const next = saved ?? (Object.keys(anchors).length ? await patchBoundaries({ initial: anchors }) : {});
      receiveBoundaries(next);
    } catch {
      // Keep the last available mapping if the connection drops.
    } finally {
      boundaryBusy = false;
    }
  }

  async function saveBoundary(start: number | null) {
    if (boundaryBusy) return;
    const targetPage = page;
    boundaryError = "";
    boundaryBusy = true;
    try {
      receiveBoundaries(await patchBoundaries({ page: targetPage, measure: start }));
      if (start !== null && page === targetPage) {
        lastFollowMeasure = measure;
        manualPage = false;
      }
    } catch {
      if (!boundaryRequest.signal.aborted) boundaryError = "Could not save the shared PDF page start. Try again.";
    } finally {
      boundaryBusy = false;
    }
  }

  async function draw(pdf: PDFDocumentProxy, number: number) {
    const attempt = ++sequence;
    const previous = rendering;
    if (previous) {
      previous.cancel();
      await previous.promise.catch(() => undefined);
    }
    if (attempt !== sequence) return;
    try {
      const current = await pdf.getPage(number);
      if (attempt !== sequence || !viewport.clientWidth || !viewport.clientHeight) return;
      const base = current.getViewport({ scale: 1 });
      const scale = Math.min(viewport.clientWidth / base.width, viewport.clientHeight / base.height);
      const size = current.getViewport({ scale });
      const density = Math.min(devicePixelRatio, 2);
      const target = canvas;
      target.width = Math.ceil(size.width * density);
      target.height = Math.ceil(size.height * density);
      target.style.width = size.width + "px";
      target.style.height = size.height + "px";
      rendering = current.render({
        canvas: target, viewport: size, transform: [density, 0, 0, density, 0, 0]
      });
      await rendering.promise;
      if (attempt === sequence) error = "";
    } catch {
      if (attempt === sequence) error = "This PDF page could not be displayed.";
    }
  }

  onMount(() => {
    let disposed = false;
    try {
      const stored = JSON.parse(localStorage.getItem("sheetplayer-pdf-pages:" + url) ?? "{}");
      anchors = Object.fromEntries(Object.entries(stored ?? {}).filter(([number, start]) =>
        Number.isSafeInteger(Number(number)) && Number(number) > 0 && Number.isSafeInteger(start) && Number(start) > 0
      )) as Record<number, number>;
    } catch { /* Start without page marks if stored values are unreadable. */ }
    void loadBoundaries();
    const refresh = setInterval(() => { if (!window.document.hidden) void loadBoundaries(); }, 15000);
    const observer = new ResizeObserver(() => { if (document) void draw(document, page); });
    observer.observe(viewport);
    void (async () => {
      try {
        const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
        if (disposed) return;
        pdf.GlobalWorkerOptions.workerSrc = workerUrl;
        loading = pdf.getDocument({ url, useWasm: false });
        const loaded = await loading.promise;
        if (disposed) return;
        page = Math.max(1, Math.min(page, loaded.numPages));
        document = loaded;
      } catch {
        if (!disposed) error = "The score PDF could not be opened.";
      }
    })();
    return () => {
      disposed = true;
      boundaryRequest.abort();
      clearInterval(refresh);
      sequence++;
      observer.disconnect();
      rendering?.cancel();
      void loading?.destroy().catch(() => undefined);
    };
  });
</script>

<section class="pdf-score" aria-label="Score PDF">
  <div class="toolbar pdf-toolbar">
    <button type="button" aria-label="Previous PDF page" disabled={page <= 1} on:click={() => turnPage(-1)}>‹</button>
    <span aria-live="polite">Page {page} / {document?.numPages ?? "–"}</span>
    <button type="button" aria-label="Next PDF page" disabled={!document || page >= document.numPages} on:click={() => turnPage(1)}>›</button>
    {#if follow && manualPage && Object.keys(anchors).length}
      <button type="button" on:click={() => { manualPage = false; }}>Resume PDF follow</button>
    {/if}
    <button type="button" disabled={!document || boundaryBusy} on:click={() => saveBoundary(measure)}>Set page start to measure {measure}</button>
    {#if anchors[page]}
      <button type="button" aria-label="Clear page start" disabled={boundaryBusy} on:click={() => saveBoundary(null)}>Clear measure {anchors[page]}</button>
    {/if}
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if boundaryError}<p role="alert">{boundaryError}</p>{/if}
  {#if follow && document && !Object.keys(anchors).length}
    <small>Mark each page’s first measure to turn pages automatically.</small>
  {/if}
  <div class="pdf-viewport" bind:this={viewport} aria-busy={!document && !error}>
    <canvas aria-label={"PDF page " + page} bind:this={canvas}></canvas>
  </div>
</section>
