// ABOUTME: Configures Gather's primary tab navigation and shared header actions.
// ABOUTME: Defines tab icons, safe-area behavior, and reusable linked header icons.
// ABOUTME: Remembers the focused tab so a cold start after iOS reclaims the app can reopen it.
import { Ionicons } from "@expo/vector-icons";
import FontAwesome from "@expo/vector-icons/FontAwesome";
import { IconProps } from "@expo/vector-icons/build/createIconSet";
import { Link, LinkProps, Tabs } from "expo-router";
import { useEffect, useRef } from "react";
import { AppState, Pressable, useColorScheme } from "react-native";
import { XStack, YStack, useTheme } from "tamagui";
import Colors from "../../constants/Styles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { setItem } from "../../utils/mmkv";
import { LastTabKey, createLastTabRecord } from "../../utils/lastTab";

function recordLastTab(tab: string) {
  const record = createLastTabRecord(tab, Date.now());
  if (record) {
    setItem(LastTabKey, record);
  }
}

/**
 * You can explore the built-in icon families and icons on the web at https://icons.expo.fyi/
 */
function TabBarIcon(props: {
  name: React.ComponentProps<typeof Ionicons>["name"];
  color: string;
}) {
  return <Ionicons size={28} style={{ marginBottom: -12 }} {...props} />;
}

export default function TabLayout() {
  const colorScheme = useColorScheme();
  const headerIcons = <MainHeaderIcons />;
  const insets = useSafeAreaInsets();
  const focusedTab = useRef("home");

  useEffect(() => {
    // Refresh the timestamp when leaving the app so the restore window is
    // measured from when the person backgrounded Gather, not from their last
    // tab switch.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        recordLastTab(focusedTab.current);
      }
    });
    return () => subscription.remove();
  }, []);

  return (
    <Tabs
      // TODO: this doesn't work on some ios lol
      safeAreaInsets={insets}
      screenListeners={({ route }) => ({
        focus: () => {
          focusedTab.current = route.name;
          recordLastTab(route.name);
        },
      })}
      screenOptions={{
        tabBarActiveTintColor: Colors[colorScheme ?? "light"].tint,
        tabBarStyle: {
          // backgroundColor: "transparent",
          // marginBottom: insets.bottom,
        },
      }}
    >
      <Tabs.Screen
        name="home"
        options={{
          tabBarLabel: "",
          headerShown: true,
          tabBarIcon: ({ color }) => <TabBarIcon name="create" color={color} />,
          headerRight: () => <HeaderIcon href="/search" icon="search" />,
        }}
      />
      <Tabs.Screen
        name="organize"
        options={{
          tabBarLabel: "",
          headerShown: false,
          tabBarIcon: ({ color }) => (
            <TabBarIcon name="file-tray-full" color={color} />
          ),
          headerRight: () => headerIcons,
        }}
      />
      <Tabs.Screen
        name="review"
        options={{
          tabBarLabel: "",
          headerShown: false,
          // compass
          // sticky-note
          // hourglass-2
          // eercast
          tabBarIcon: ({ color }) => (
            <TabBarIcon name="aperture" color={color} />
          ),
          headerRight: () => headerIcons,
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          tabBarLabel: "",
          headerShown: false,
          tabBarIcon: ({ color }) => (
            <TabBarIcon name="person-circle" color={color} />
          ),
          headerRight: () => headerIcons,
        }}
      />
    </Tabs>
  );
}

export function MainHeaderIcons() {
  const theme = useTheme();
  return null;
  return (
    <XStack
      space="$4"
      paddingRight="$3"
      alignItems="center"
      height="100%"
      marginBottom="$2"
    >
      <Link href="/feedback" asChild>
        <Pressable>
          {({ pressed }) => (
            <FontAwesome
              name="bug"
              size={25}
              color={theme.color?.get()}
              style={{ opacity: pressed ? 0.5 : 1 }}
            />
          )}
        </Pressable>
      </Link>
    </XStack>
  );
}

export function HeaderIcon({
  href,
  icon,
}: {
  href: LinkProps["href"];
  icon: IconProps<any>["name"];
}) {
  const theme = useTheme();

  return (
    <YStack paddingHorizontal="$2">
      <Link href={href} asChild>
        <Pressable>
          {({ pressed }) => (
            <FontAwesome
              name={icon}
              size={25}
              color={theme.color?.get()}
              style={{ opacity: pressed ? 0.5 : 1 }}
            />
          )}
        </Pressable>
      </Link>
    </YStack>
  );
}
