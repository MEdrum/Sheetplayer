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

  function markPage() {
    anchors = Object.fromEntries(Object.entries(anchors).filter(([number, start]) =>
      Number(number) !== page && start !== measure));
    anchors = { ...anchors, [page]: measure };
    lastFollowMeasure = measure;
    manualPage = false;
    localStorage.setItem("sheetplayer-pdf-pages:" + url, JSON.stringify(anchors));
  }

  function clearMark() {
    const next = { ...anchors };
    delete next[page];
    anchors = next;
    localStorage.setItem("sheetplayer-pdf-pages:" + url, JSON.stringify(anchors));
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
    <button type="button" disabled={!document} on:click={markPage}>Set page start to measure {measure}</button>
    {#if anchors[page]}
      <button type="button" aria-label="Clear page start" on:click={clearMark}>Clear measure {anchors[page]}</button>
    {/if}
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if follow && document && !Object.keys(anchors).length}
    <small>Mark each page’s first measure to turn pages automatically.</small>
  {/if}
  <div class="pdf-viewport" bind:this={viewport} aria-busy={!document && !error}>
    <canvas aria-label={"PDF page " + page} bind:this={canvas}></canvas>
  </div>
</section>
