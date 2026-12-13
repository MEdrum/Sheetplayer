declare global {
  const __SHEETPLAYER_REVISION__: string;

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
