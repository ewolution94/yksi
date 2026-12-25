<!--
  Settings, the family's way (plans/settings-alignment.md): Folio's ewo-sheet, opened from the bar's
  ewo-settings-button, General first: Language and Theme (ewo-settings-basics; the dark side is the
  user's "dark mode of sorts", 2026-10-20), then the sounds. During a match (`room` given) it opens
  with "This match" first: the host can end it for everyone, anyone can leave, each after a second
  tap that says what it does (development/plans/end-game.md); a solo game can be given up. From
  Würfle's Settings.svelte, the theme from Schätzle's.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import GuideRow from './GuideRow.svelte';
  import { themeShift } from '../../vendor/ewo/elements/theme-shift.js';
  import { storedTheme, type ThemeChoice } from '../../vendor/ewo/elements/theme-toggle.js';
  import { effectiveTheme, onThemeChange } from '../../vendor/ewo/elements/base.js';
  import { ApiError } from '../lib/api';
  import { defaultLang, errorText, i18n, setLanguage, t, type LangChoice } from '../lib/i18n.svelte';
  import type { Room } from '../lib/room.svelte';
  import { play, setSound, sound } from '../lib/sound.svelte';
  import { applyTheme, themeShown } from '../lib/theme';
  import { ui } from '../lib/ui.svelte';
  import { actAt } from '../lib/waits';

  let {
    open,
    onclose,
    room = null,
    onleave,
    ongiveup,
  }: {
    open: boolean;
    onclose: () => void;
    room?: Room | null;
    onleave?: (from: Event) => Promise<void>;
    /** A solo game: give it up. */
    ongiveup?: () => void;
  } = $props();

  const view = $derived(room?.view ?? null);
  const isHost = $derived(Boolean(view && view.me === view.host));
  const hostName = $derived(view?.players.find((p) => p.id === view.host)?.name ?? '');
  let sure: 'end' | 'leave' | 'giveup' | null = $state(null);
  /** "Yes, end it" stands where "End the game" was: the second tap of a double tap isn't an answer. */
  let asked = 0;
  $effect(() => {
    if (sure) asked = performance.now();
  });
  function tooSoon(event: Event) {
    if (performance.now() - asked < 500) event.stopPropagation();
  }
  let error = $state('');
  $effect(() => {
    if (!open) {
      sure = null;
      error = '';
    }
  });

  async function end(from: Event) {
    error = '';
    try {
      await actAt(room!, 'stop', undefined, from);
    } catch (e) {
      error = errorText(e instanceof ApiError ? e.code : 'other');
    }
  }

  async function leave(from: Event) {
    error = '';
    try {
      await onleave?.(from);
    } catch (e) {
      error = errorText(e instanceof ApiError ? e.code : 'other');
    }
  }

  let shown = $state(false);
  $effect(() => {
    if (open) shown = true;
  });
  function closed() {
    shown = false;
    onclose();
  }

  let theme: ThemeChoice = $state(storedTheme());
  // Another tab, or the system's own switch while on Default: the row shows what's stored.
  onMount(() => onThemeChange(() => (theme = storedTheme())));

  /**
   * The picked control updates at once; the page changes under themeShift's veil when it really
   * changes, and at once when it doesn't (Default while the page already shows that side: Dashboard's
   * theme, or the system's).
   */
  function pickLanguage(next: LangChoice) {
    if (next === i18n.choice) return;
    const shows = next === 'system' ? defaultLang() : next;
    if (shows === i18n.lang) setLanguage(next);
    else themeShift(() => setLanguage(next));
  }

  function pickTheme(next: ThemeChoice) {
    if (next === theme) return;
    theme = next;
    const prefersDark = matchMedia('(prefers-color-scheme: dark)').matches;
    const shown = themeShown(next);
    const shows = shown === 'system' ? (prefersDark ? 'dark' : 'light') : shown;
    if (shows === effectiveTheme()) applyTheme(next);
    else themeShift(() => applyTheme(next));
  }
</script>

<ewo-sheet {open} label={t('settings')} oncancel={onclose} onclose={closed}>
  <span slot="heading">{t('settings')}</span>
  {#if shown}
    <div class="guide"><GuideRow before={onclose} /></div>
    {#if (room && view?.phase === 'play') || ongiveup}
      <section class="game" onclickcapture={tooSoon}>
        <h3 class="label">{t('thisGame')}</h3>
        {#if sure === 'end'}
          <p class="sure">{t('endSure')}</p>
          <div class="pair">
            <button class="btn danger-fill" type="button" onclick={end}>{t('endYes')}</button>
            <button class="btn" type="button" onclick={() => (sure = null)}>{t('keepPlaying')}</button>
          </div>
        {:else if sure === 'leave'}
          <p class="sure">{isHost ? t('leaveSureHost') : t('leaveSure')}</p>
          <div class="pair">
            <button class="btn danger-fill" type="button" onclick={leave}>{t('leaveYes')}</button>
            <button class="btn" type="button" onclick={() => (sure = null)}>{t('keepPlaying')}</button>
          </div>
        {:else if sure === 'giveup'}
          <p class="sure">{t('soloEndSure')}</p>
          <div class="pair">
            <button class="btn danger-fill" type="button" onclick={() => ongiveup?.()}>{t('soloEndYes')}</button>
            <button class="btn" type="button" onclick={() => (sure = null)}>{t('keepPlaying')}</button>
          </div>
        {:else if ongiveup}
          <button class="btn" type="button" onclick={() => (sure = 'giveup')}>{t('soloEnd')}</button>
        {:else}
          <div class="pair">
            {#if isHost}
              <button class="btn" type="button" onclick={() => (sure = 'end')}>{t('stopGame')}</button>
            {/if}
            <button class="btn quiet" type="button" onclick={() => (sure = 'leave')}>{t('leaveGame')}</button>
          </div>
          {#if !isHost}<p class="hint">{t('endHint', { name: hostName })}</p>{/if}
        {/if}
        {#if error}<p class="error" role="alert">{error}</p>{/if}
      </section>
    {/if}
    <section>
      <h3 class="label">{t('general')}</h3>
      <ewo-settings-basics
        language={i18n.choice}
        {theme}
        onlanguage-change={(e) => pickLanguage(e.detail.value)}
        ontheme-change={(e) => pickTheme(e.detail.value)}
      ></ewo-settings-basics>
      <div class="row">
        <span class="name">{t('soundsHint')}</span>
        <ewo-switch
          checked={sound.on}
          aria-label={t('sounds')}
          onchange={(e) => {
            setSound(e.detail.checked);
            if (e.detail.checked) play.call();
          }}
        ></ewo-switch>
      </div>
    </section>

    <!-- Bugs and ideas, to Dashboard; shows nothing until /_f.js has defined it. -->
    <section class="feedback">
      <ewo-feedback></ewo-feedback>
    </section>
  {/if}
</ewo-sheet>

<style>
  .feedback:has(ewo-feedback:not(:defined)) {
    display: none;
  }
  .guide {
    margin-bottom: 22px;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding-bottom: 8px;
  }
  section + section {
    padding-top: 20px;
    border-top: 1px solid var(--line);
  }
  h3 {
    margin: 0;
  }
  .game {
    padding-bottom: 16px;
    margin-bottom: 4px;
    border-bottom: 1.5px solid var(--line);
  }
  .hint {
    margin: 0;
    font-size: 13px;
    color: var(--mute);
  }
  .error {
    margin: 0;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .name {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 15px;
  }
</style>
