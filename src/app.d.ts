declare global {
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
