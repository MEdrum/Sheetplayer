declare global {
  const __SHEETPLAYER_REVISION__: string | null;
  const __SHEETPLAYER_COMMIT__: string | null;

  namespace App {
    interface PageState {
      scoreHistory?: "base" | "guard";
    }

    interface Locals {
      sessionId: string;
    }
  }
}

export {};
