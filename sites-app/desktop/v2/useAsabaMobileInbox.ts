import { useEffect, useState } from "react";
import { asabaMobileBridgeApi, MOBILE_INBOX_CHANGE, type MobileInboxChange, type MobileInboxItem } from "./asabaMobileBridgeApi";

export function useAsabaMobileInbox() {
  const [items, setItems] = useState<MobileInboxItem[]>([]);
  useEffect(() => {
    let active = true;
    function receive(event: Event) {
      const detail = (event as CustomEvent<MobileInboxChange>).detail;
      if ("items" in detail) setItems(detail.items);
      else if ("removed" in detail) setItems((current) => current.filter(({ id }) => id !== detail.removed));
      else {
        setItems([]);
        if (detail.config.enabled && detail.config.hasCredentials) void asabaMobileBridgeApi.pull().catch(() => {});
      }
    }
    window.addEventListener(MOBILE_INBOX_CHANGE, receive);
    const timer = window.setTimeout(() => {
      void asabaMobileBridgeApi.status().then((status) => {
        if (active && status.enabled && status.hasCredentials) return asabaMobileBridgeApi.pull();
      }).catch(() => {});
    }, 5000);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener(MOBILE_INBOX_CHANGE, receive);
    };
  }, []);
  return items;
}
