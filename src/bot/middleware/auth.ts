import type { Context, MiddlewareFn } from "grammy";
import { isUserAllowed } from "../../lib/auth";

export function createAuthMiddleware(env: Env): MiddlewareFn<Context> {
  return async (ctx, next) => {
    const userId = ctx.from?.id;
    if (!isUserAllowed(userId, env.ALLOWED_USER_IDS)) {
      console.log(
        JSON.stringify({
          message: "blocked unauthorized telegram user",
          user_id: userId ?? null,
          chat_id: ctx.chat?.id ?? null,
          update_id: ctx.update.update_id,
        }),
      );
      return;
    }
    await next();
  };
}
