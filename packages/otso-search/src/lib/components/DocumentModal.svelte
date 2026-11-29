<script lang="ts">
  import RecordView from './RecordView.svelte';

  // A record over the page: a bottom sheet on phones, a dialog on windows too
  // narrow for the side panel.
  interface Props {
    documentId: number | null;
    query?: string;
    repeats?: { count: number; firstTs: number; lastTs: number } | null;
    onClose: () => void;
  }

  let { documentId, query = '', repeats = null, onClose }: Props = $props();

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && documentId !== null) {
      // Handled here: the page's own Escape (clear the filters) shouldn't run too
      e.preventDefault();
      onClose();
    }
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) {
      onClose();
    }
  }
</script>

<svelte:window onkeydown={handleKeyDown} />

{#if documentId !== null}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="backdrop"
    onclick={handleBackdropClick}
    onkeydown={handleKeyDown}
    role="dialog"
    aria-modal="true"
    aria-label="Record"
  >
    <div class="modal">
      <div class="header">
        <button class="close" onclick={onClose} aria-label="Close">×</button>
      </div>
      <div class="content">
        <RecordView {documentId} {query} {repeats} />
      </div>
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.7);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 100;
  }

  .modal {
    background: var(--panel);
    border: 1px solid var(--line-2);
    border-radius: 12px;
    max-width: 720px;
    max-height: 80vh;
    width: 90%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .header {
    display: flex;
    justify-content: flex-end;
    padding: 4px 4px 0;
  }

  .close {
    width: 44px;
    height: 44px;
    background: none;
    border: none;
    color: var(--text-2);
    font-size: 24px;
    cursor: pointer;
    line-height: 1;
  }

  .close:hover {
    color: var(--text);
  }

  .content {
    padding: 0 24px 24px;
    overflow: auto;
    flex: 1;
  }

  /* Phones: a bottom sheet */
  @media (max-width: 720px), (max-width: 950px) and (pointer: coarse) {
    .backdrop {
      align-items: flex-end;
    }

    .modal {
      width: 100%;
      max-width: none;
      max-height: 88vh;
      max-height: 88dvh;
      border: none;
      border-top: 1px solid var(--line-2);
      border-radius: 16px 16px 0 0;
    }

    .content {
      padding: 0 max(16px, env(safe-area-inset-right)) calc(16px + env(safe-area-inset-bottom))
        max(16px, env(safe-area-inset-left));
      overscroll-behavior: contain;
      -webkit-overflow-scrolling: touch;
    }
  }
</style>
