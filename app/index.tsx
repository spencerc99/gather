import { useFocusEffect, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { getBoolean, getItem } from "../utils/mmkv";
import { LastTabKey, getInitialTabPath } from "../utils/lastTab";

export default function App() {
  const router = useRouter();
  const [seenIntro, setSeenIntro] = useState<boolean | null>(null);

  useEffect(() => {
    if (seenIntro === null) return;
    // On a cold start (including after iOS reclaims a backgrounded Gather for
    // memory), reopen the tab the person was on if they left recently.
    router.replace(
      seenIntro ? getInitialTabPath(getItem(LastTabKey), Date.now()) : "/intro",
    );
  }, [seenIntro]);

  useFocusEffect(() => {
    const hasSeenIntro = getBoolean("seenIntro");
    setSeenIntro(Boolean(hasSeenIntro));
  });

  return null;
}
