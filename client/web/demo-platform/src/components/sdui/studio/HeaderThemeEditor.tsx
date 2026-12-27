"use client";

// Header & Sector Tiles editor: the widget plane's `header_theme`, which is what the customer app
// paints above the Home feed — surface colour, search bar, rotating hints and the app-switcher
// tiles. Saving publishes the theme to the widget plane; the section plane is untouched.

import { useEffect, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import type { SduiHeaderTheme } from "@/lib/sdui/layoutSchema";
import { SDUI_SECTOR_APPS } from "@/lib/sdui/layoutSchema";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";

type Tile = NonNullable<SduiHeaderTheme["sector_tiles"]>[number];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The published theme, or null when this scope has no widget document yet. */
  theme: SduiHeaderTheme | null;
  /** The scope being edited, shown in the sheet so a district publish is never ambiguous. */
  scopeLabel: string;
  saving: boolean;
  onSave: (theme: SduiHeaderTheme) => void;
}

const HEX = /^#[0-9A-Fa-f]{6}$/;

function newTile(index: number): Tile {
  return {
    id: `tile_${index + 1}`,
    label: "New tile",
    badge: "",
    accent_hex: "#1E63F5",
    app: "mart",
    enabled: true,
  };
}

/** ColourField pairs the hex input with a native swatch so a malformed value is visible at once. */
function ColourField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const valid = HEX.test(value);
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={`${label} swatch`}
          value={valid ? value : "#000000"}
          onChange={(event) => onChange(event.target.value.toUpperCase())}
          className="h-9 w-10 cursor-pointer rounded border bg-background"
        />
        <Input
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value.toUpperCase())}
          className={valid ? "font-mono" : "font-mono border-destructive"}
          placeholder="#RRGGBB"
        />
      </div>
    </div>
  );
}

export function HeaderThemeEditor({
  open,
  onOpenChange,
  theme,
  scopeLabel,
  saving,
  onSave,
}: Props) {
  const [backgroundHex, setBackgroundHex] = useState("#0B1F3A");
  const [searchBarBgHex, setSearchBarBgHex] = useState("#15315A");
  const [statusBarStyle, setStatusBarStyle] = useState<"light" | "dark">("light");
  const [placeholders, setPlaceholders] = useState<string[]>([]);
  const [tiles, setTiles] = useState<Tile[]>([]);

  useEffect(() => {
    if (!open) return;
    setBackgroundHex(theme?.background_hex ?? "#0B1F3A");
    setSearchBarBgHex(theme?.search_bar_bg_hex ?? "#15315A");
    setStatusBarStyle(theme?.status_bar_style ?? "light");
    setPlaceholders(theme?.search_placeholders ?? []);
    setTiles(theme?.sector_tiles ?? []);
  }, [open, theme]);

  const patchTile = (index: number, patch: Partial<Tile>) => {
    setTiles((current) => current.map((tile, i) => (i === index ? { ...tile, ...patch } : tile)));
  };

  const save = () => {
    onSave({
      background_hex: backgroundHex,
      search_bar_bg_hex: searchBarBgHex,
      status_bar_style: statusBarStyle,
      ...(placeholders.length > 0
        ? { search_placeholders: placeholders.map((value) => value.trim()).filter(Boolean) }
        : {}),
      ...(tiles.length > 0
        ? {
            sector_tiles: tiles.map((tile) => ({
              id: tile.id,
              label: tile.label,
              accent_hex: tile.accent_hex,
              app: tile.app,
              enabled: tile.enabled,
              ...(tile.subtitle?.trim() ? { subtitle: tile.subtitle.trim() } : {}),
              ...(tile.badge?.trim() ? { badge: tile.badge.trim() } : {}),
              ...(tile.route?.trim() ? { route: tile.route.trim() } : {}),
            })),
          }
        : {}),
    });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Header &amp; sector tiles</SheetTitle>
          <SheetDescription>
            The widget plane for {scopeLabel}: what the app paints above the Home feed.
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 space-y-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <ColourField
              id="header-background"
              label="Header background"
              value={backgroundHex}
              onChange={setBackgroundHex}
            />
            <ColourField
              id="header-search-bg"
              label="Search bar"
              value={searchBarBgHex}
              onChange={setSearchBarBgHex}
            />
            <div className="space-y-1">
              <Label>Status bar icons</Label>
              <Select
                value={statusBarStyle}
                onValueChange={(value) => setStatusBarStyle(value as "light" | "dark")}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="light">Light (on dark surfaces)</SelectItem>
                  <SelectItem value="dark">Dark (on light surfaces)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Rotating search hints</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={placeholders.length >= 6}
                onClick={() => setPlaceholders((current) => [...current, ""])}
              >
                <Plus className="mr-1 h-3 w-3" /> Add
              </Button>
            </div>
            {placeholders.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Empty means the app shows its own hint.
              </p>
            ) : (
              placeholders.map((value, index) => (
                <div key={index} className="flex items-center gap-2">
                  <Input
                    value={value}
                    maxLength={48}
                    placeholder="Search for milk"
                    onChange={(event) =>
                      setPlaceholders((current) =>
                        current.map((entry, i) => (i === index ? event.target.value : entry)),
                      )
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Remove hint"
                    onClick={() =>
                      setPlaceholders((current) => current.filter((_, i) => i !== index))
                    }
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Sector tiles</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={tiles.length >= 6}
                onClick={() => setTiles((current) => [...current, newTile(current.length)])}
              >
                <Plus className="mr-1 h-3 w-3" /> Add tile
              </Button>
            </div>
            {tiles.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Empty means the app shows its own default three tiles.
              </p>
            ) : (
              <div className="space-y-3">
                {tiles.map((tile, index) => (
                  <div key={index} className="space-y-2 rounded-md border p-3">
                    <div className="flex items-center gap-2">
                      <Input
                        aria-label="Tile id"
                        value={tile.id}
                        className="font-mono text-xs"
                        onChange={(event) =>
                          patchTile(index, {
                            id: event.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"),
                          })
                        }
                      />
                      <Badge variant={tile.enabled ? "default" : "secondary"}>
                        {tile.enabled ? "Shown" : "Hidden"}
                      </Badge>
                      <Switch
                        aria-label="Tile shown"
                        checked={tile.enabled}
                        onCheckedChange={(checked) => patchTile(index, { enabled: checked })}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Delete tile"
                        onClick={() => setTiles((current) => current.filter((_, i) => i !== index))}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label>Label</Label>
                        <Input
                          value={tile.label}
                          maxLength={24}
                          onChange={(event) => patchTile(index, { label: event.target.value })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>Badge</Label>
                        <Input
                          value={tile.badge ?? ""}
                          maxLength={12}
                          placeholder="10 min"
                          onChange={(event) => patchTile(index, { badge: event.target.value })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>Subtitle</Label>
                        <Input
                          value={tile.subtitle ?? ""}
                          maxLength={40}
                          onChange={(event) => patchTile(index, { subtitle: event.target.value })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>Opens</Label>
                        <Select
                          value={tile.app}
                          onValueChange={(value) =>
                            patchTile(index, { app: value as Tile["app"] })
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {SDUI_SECTOR_APPS.map((app) => (
                              <SelectItem key={app} value={app}>
                                {app}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1 sm:col-span-2">
                        <Label>Deep link (optional)</Label>
                        <Input
                          value={tile.route ?? ""}
                          placeholder="faazio://mart/category/dairy"
                          className="font-mono text-xs"
                          onChange={(event) => patchTile(index, { route: event.target.value })}
                        />
                      </div>
                    </div>
                    <ColourField
                      id={`tile-accent-${index}`}
                      label="Accent"
                      value={tile.accent_hex}
                      onChange={(value) => patchTile(index, { accent_hex: value })}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="mt-6 flex justify-end gap-2 pb-6">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" onClick={save} disabled={saving}>
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Publish header
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
