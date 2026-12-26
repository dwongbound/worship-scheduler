// iPhone push notifications for one person — the server side.
//
// Called beside every personal bot DM (lib/orgIntegration.ts orgMessagingContext
// hands the notifiers a sender that does both), so a push says exactly what the
// DM says and obeys the same org switches. On top of those, the person's own
// switches (User.pushPrefs, same keys) decide. Never throws.
import { prisma } from "../prisma";
import { notificationEnabled, parseNotificationPrefs, type NotificationType } from "../notificationPrefs";
import { apnsConfig, sendApns } from "./apns";
import { pushFromChatText } from "./message";
import { appBadgeFor } from "../notifications";

/** Is push configured at all? Without it nothing is read or sent. */
export function pushConfigured(): boolean {
  return apnsConfig() !== null;
}

/**
 * Push `text` (a DM, in Slack markup) to every phone `userId` has registered,
 * unless they've switched this kind off. Tokens Apple calls dead are deleted.
 * Returns how many phones it reached.
 */
export async function pushToUser(
  userId: string,
  type: NotificationType,
  text: string
): Promise<number> {
  try {
    const config = apnsConfig();
    if (!config) return 0;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { pushPrefs: true, pushDevices: { select: { id: true, token: true, environment: true } } },
    });
    if (!user || user.pushDevices.length === 0) return 0;
    if (!notificationEnabled(parseNotificationPrefs(user.pushPrefs), type)) return 0;

    // The icon's number rides on every push, so it's right while the app is
    // closed. A count that fails to load just leaves the icon as it was.
    const badge = await appBadgeFor(userId).catch(() => null);
    const message = { ...pushFromChatText(text), badge };
    let reached = 0;
    for (const device of user.pushDevices) {
      const result = await sendApns(device, message, { config });
      if (result === "sent") reached++;
      if (result === "gone") {
        await prisma.pushDevice.delete({ where: { id: device.id } }).catch(() => {});
      }
    }
    return reached;
  } catch (err) {
    console.error("[push] push failed", err);
    return 0;
  }
}
