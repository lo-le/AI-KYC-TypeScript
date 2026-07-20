import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { NotFoundError } from "./store";
import { ValidationError } from "./util";
import { ConfigurationError } from "./agent/connectors";

/** Shared error mapping for route handlers. */
export async function handle<T>(fn: () => Promise<T>): Promise<NextResponse> {
  try {
    return NextResponse.json(await fn());
  } catch (error) {
    if (error instanceof NotFoundError) {
      return NextResponse.json({ detail: error.message }, { status: 404 });
    }
    if (error instanceof ValidationError) {
      return NextResponse.json({ detail: error.errors }, { status: 422 });
    }
    if (error instanceof ZodError) {
      return NextResponse.json({ detail: error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 422 });
    }
    if (error instanceof ConfigurationError) {
      return NextResponse.json({ detail: error.message }, { status: 503 });
    }
    console.error(error);
    const message = error instanceof Error ? error.message : "internal error";
    return NextResponse.json({ detail: message }, { status: 500 });
  }
}
