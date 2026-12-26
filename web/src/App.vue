<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { RouterView, useRoute, useRouter } from "vue-router";
import type { TaskSummary } from "../../src/contracts.js";
import ArchivesPanel from "./ArchivesPanel.vue";
import AccountChoices from "./AccountChoices.vue";
import {
  MAX_REQUEST_BYTES,
  rankingActive,
  taskActive,
  type TaskAction,
} from "./api.js";
import BootPanel from "./BootPanel.vue";
import { errorText } from "./format.js";
import RankingPanel from "./RankingPanel.vue";
import TasksPanel from "./TasksPanel.vue";
import { useDirectoryPicker } from "./useDirectoryPicker.js";
import { useLetterService } from "./useLetterService.js";

const { state, operation, error, statusError, refresh, act } =
  useLetterService();
const { embedded, picking, pick } = useDirectoryPicker();
const route = useRoute();
const router = useRouter();
const previewConstruction = computed(
  () => route.query.preview === "construction",
);
const construction = computed(
  () => previewConstruction.value || state.value?.startSupported === false,
);
const showBoot = computed(
  () => construction.value || !state.value?.running || route.name === "boot",
);
const openArchivesAfterConsent = ref(false);
const initialVersion = ref<{ id: string; mode: "quick" | "free" }>();
const shelf = ref<HTMLDialogElement>();
const shelfOpen = ref(false);
const shelfTab = ref<"materials" | "letters" | "tasks">("materials");
const archives = computed(
  () => state.value?.tasks.filter((task) => task.hasMaterials) ?? [],
);
const currentTask = computed(() => state.value?.tasks.find(taskActive));
const autoOpen = ref("");
const hasHistory = computed(
  () => !previewConstruction.value && !!state.value?.savedLetters.length,
);
const chosenAccount = ref("");
const prepareDialog = ref<HTMLDialogElement>();
const manifestInput = ref<HTMLInputElement>();
const chooseManifestButton = ref<HTMLButtonElement>();
const prepareId = ref("");
const prepareNeedsFile = ref(false);
let prepareSequence = 0;
let cancelSessionNavigation: (() => void) | undefined;
let sessionNavigationSequence = 0;
const prepareAccount = computed(() =>
  state.value?.sources.find((source) => source.id === prepareId.value),
);

const hasActiveTask = computed(
  () => state.value?.tasks.some(taskActive) ?? false,
);
const accountBusy = computed(
  () =>
    picking.value ||
    !!operation.value ||
    !!state.value?.validating ||
    hasActiveTask.value,
);
const busy = computed(
  () => accountBusy.value || rankingActive(state.value?.rank),
);
const bootStatus = computed(() => {
  if (operation.value === "start") return "正在等电脑微信回应…";
  if (state.value) return "";
  return statusError.value ? "未能读取服务状态" : "正在检查服务状态";
});

let firstVisit = !previewConstruction.value && route.name === "boot";
watch(
  state,
  (snapshot) => {
    if (!snapshot) return;
    if (firstVisit) {
      firstVisit = false;
      if (snapshot.running && !busy.value) void detect();
    }
    const accounts = snapshot.sources;
    if (!accounts.some((account) => account.id === chosenAccount.value)) {
      chosenAccount.value = accounts.length === 1 ? accounts[0].id : "";
    }
    if (!snapshot.verified && shelfTab.value !== "letters")
      shelf.value?.close();
    if (
      prepareId.value &&
      !accounts.some((account) => account.id === prepareId.value)
    )
      prepareDialog.value?.close();
    const target =
      autoOpen.value &&
      snapshot.tasks.find((task) => task.id === autoOpen.value);
    if (target && (target.sessionId || !taskActive(target))) {
      autoOpen.value = "";
      if (target.sessionId) openSession(target.sessionId);
    }
  },
  { flush: "sync" },
);

async function enterDesk(materials = false) {
  if (construction.value || !state.value || operation.value) return;
  if (!state.value.running && !(await act({ kind: "start" }))) return;
  if (!state.value.running) return;
  openArchivesAfterConsent.value = materials && !state.value.verified;
  await router.push({ name: "workspace" });
  await nextTick();
  if (materials && state.value.verified) openShelf("materials");
  else if (!state.value.verified && state.value.sources.length === 1)
    beginPrepare();
}

function openLatest() {
  const latest = state.value?.savedLetters[0];
  if (!latest) return;
  openShelf("letters", {
    id: latest.id,
    mode: latest.hasLetter ? "free" : "quick",
  });
}

function openShelf(
  tab: typeof shelfTab.value,
  version?: typeof initialVersion.value,
) {
  initialVersion.value = version;
  shelfTab.value = tab;
  shelfOpen.value = true;
  shelf.value?.showModal();
}

async function detect() {
  chosenAccount.value = "";
  await act({ kind: "detect" });
}

watch(
  () => route.fullPath,
  () => {
    shelf.value?.close();
    if (route.name === "boot") openArchivesAfterConsent.value = false;
    window.scrollTo(0, 0);
  },
);

watch(
  () => route.params.taskId,
  (id) => {
    if (typeof id === "string" && state.value?.running) void refresh();
  },
);

onBeforeUnmount(() => cancelSessionNavigation?.());

async function stop() {
  if (
    (hasActiveTask.value || rankingActive(state.value?.rank)) &&
    !window.confirm(
      "现在离开，会中断这次整理或写信。已经收好的材料和来信都会保留。确定结束服务吗？",
    )
  )
    return;
  if (await act({ kind: "stop" })) await router.replace({ name: "boot" });
}

async function logout() {
  const verified = state.value?.verified;
  if (!verified || busy.value) return;
  if (
    !window.confirm(
      "注销会删除这台电脑为当前账号保存的读取密钥，并退出当前的读取状态。聊天记录、材料和来信不会删除。确定注销吗？",
    )
  )
    return;
  await act({ kind: "logout", input: { id: verified.id } });
}

function beginPrepare() {
  const dialog = prepareDialog.value;
  if (!dialog || dialog.open || accountBusy.value || !chosenAccount.value)
    return;
  error.value = "";
  prepareId.value = chosenAccount.value;
  prepareNeedsFile.value = false;
  prepareSequence++;
  dialog.showModal();
}

function resetPrepare() {
  if (prepareDialog.value?.open) return;
  prepareId.value = "";
  error.value = "";
  if (manifestInput.value) manifestInput.value.value = "";
}

async function prepare(manifestText?: string) {
  const id = prepareId.value;
  if (!id || !prepareAccount.value || accountBusy.value) return;
  const result = await act({
    kind: "prepare",
    input: {
      id,
      consent: true,
      ...(manifestText === undefined ? {} : { manifestText }),
    },
  });
  if (!result || prepareId.value !== id) return;
  if (result.prepareFileRequired) {
    prepareNeedsFile.value = true;
    await nextTick();
    chooseManifestButton.value?.focus();
    return;
  }
  if (result.verified?.id !== id) return;
  prepareDialog.value?.close();
  if (openArchivesAfterConsent.value) {
    openArchivesAfterConsent.value = false;
    openShelf("materials");
  }
}

async function prepareFromFile(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !prepareNeedsFile.value || !prepareId.value || accountBusy.value)
    return;
  const sequence = prepareSequence;
  if (file.size >= MAX_REQUEST_BYTES) {
    error.value = "读取配置文件过大，请选择较小的 JSON 文件";
    return;
  }
  try {
    const text = await file.text();
    if (prepareDialog.value?.open && prepareSequence === sequence)
      await prepare(text);
  } catch {
    if (prepareDialog.value?.open && prepareSequence === sequence)
      error.value = "无法读取所选择的配置文件";
  }
}

async function selectDirectory(path?: string) {
  if (accountBusy.value) return;
  error.value = "";
  try {
    const location = path || (await pick());
    if (location) await act({ kind: "discover", input: { location } });
  } catch (failure) {
    error.value = errorText(failure);
  }
}

type WritingMode = "quick" | "free";
type Collect = { rankId: string; groupIds: string[]; mode?: WritingMode };

function visitTask(id: string) {
  shelf.value?.close();
  return router.push({ name: "task", params: { taskId: id } });
}

function followTask(task: TaskSummary) {
  // The service can fall back to a conversation after collecting the materials.
  if (task.sessionId) openSession(task.sessionId);
  else if (taskActive(task)) autoOpen.value = task.id;
}

async function startTask(
  command:
    | { kind: "export"; input: Collect }
    | { kind: "resume"; id: string; input: { mode: WritingMode } },
) {
  const previous = new Set(state.value?.tasks.map((task) => task.id));
  const result = await act(command);
  const created = result?.tasks.find((task) => !previous.has(task.id));
  if (!created) return;
  await visitTask(created.id);
  if (command.input.mode)
    followTask(
      state.value?.tasks.find((task) => task.id === created.id) ?? created,
    );
}

function exportGroups(input: Collect) {
  return startTask({ kind: "export", input });
}
function resume(id: string, mode: WritingMode) {
  return startTask({ kind: "resume", id, input: { mode } });
}

async function deleteArchive(id: string) {
  if (busy.value || !archives.value.some((item) => item.id === id)) return;
  const result = await act({ kind: "delete", id, input: { confirm: true } });
  if (result && route.params.taskId === id)
    await router.replace({ name: "workspace" });
}

function openSession(sessionId: string) {
  const origin = window.location.origin;
  const unavailable =
    "未能跳转到 DSH 对话，请在 DSH 会话列表中打开这封来信的对话。";
  error.value = "";
  cancelSessionNavigation?.();
  if (!embedded || origin === "null") {
    error.value = unavailable;
    return;
  }
  const requestId =
    globalThis.crypto?.randomUUID?.() ??
    String(performance.timeOrigin) + "." + ++sessionNavigationSequence;
  const timer = window.setTimeout(() => finish(unavailable), 2000);
  function cleanup() {
    window.clearTimeout(timer);
    window.removeEventListener("message", receive);
    cancelSessionNavigation = undefined;
  }
  function finish(failure?: string) {
    cleanup();
    if (failure) error.value = failure;
  }
  function receive(event: MessageEvent<unknown>) {
    if (event.source !== window.parent || event.origin !== origin) return;
    const data = event.data;
    if (
      typeof data !== "object" ||
      data === null ||
      !("type" in data) ||
      data.type !== "year-end-letter:session-result" ||
      !("requestId" in data) ||
      data.requestId !== requestId ||
      !("status" in data)
    )
      return;
    finish(data.status === "opened" ? undefined : unavailable);
  }
  cancelSessionNavigation = cleanup;
  window.addEventListener("message", receive);
  try {
    window.parent.postMessage(
      { type: "year-end-letter:open-session", requestId, sessionId },
      origin,
    );
  } catch {
    finish(unavailable);
  }
}

async function onTaskAction(id: string, action: TaskAction) {
  const previousSession = state.value?.tasks.find(
    (task) => task.id === id,
  )?.sessionId;
  const result = await act({ kind: "task", id, action });
  const task = result?.tasks.find((task) => task.id === id);
  if (
    task &&
    (action === "handoff" || (action === "quick" && !previousSession))
  )
    followTask(task);
}
</script>

<template>
  <main :class="showBoot ? 'boot-shell' : 'writing-desk'">
    <div class="winter-scene" aria-hidden="true"></div>
    <header
      v-if="!embedded || !showBoot || (state?.running && !construction)"
      class="topbar"
    >
      <a v-if="!embedded" class="back-link" href="/">← 返回 DSH</a>
      <nav
        v-if="state?.running && !construction"
        class="desk-actions"
        aria-label="本机服务"
      >
        <span v-if="state.verified" id="ready-account">{{
          state.verified.label
        }}</span>
        <button
          v-if="state.verified"
          id="logout"
          type="button"
          :disabled="busy"
          title="注销并删除本机保存的读取密钥"
          @click="logout"
        >
          注销
        </button>
        <button
          v-if="!showBoot && state.verified"
          id="archives"
          type="button"
          @click="openShelf('materials')"
        >
          材料存档
        </button>
        <button
          v-if="!showBoot"
          id="history"
          type="button"
          @click="openShelf('letters')"
        >
          历史来信
        </button>
        <button
          id="stop"
          title="停止服务"
          type="button"
          :disabled="!!operation || picking"
          @click="stop"
        >
          结束本次服务
        </button>
      </nav>
    </header>
    <p
      v-if="!showBoot && !prepareId && !shelf?.open && (statusError || error)"
      id="page-error"
      class="notice error"
      role="alert"
    >
      {{ statusError || error }}
    </p>
    <RouterView v-slot="{ Component }">
      <component
        v-if="showBoot"
        :is="route.name === 'boot' ? Component : BootPanel"
        :status="bootStatus"
        :construction="construction"
        :error="previewConstruction ? '' : statusError || error"
        :has-history="hasHistory"
        :disabled="!state || !!operation"
        :can-retry="!state && !!statusError"
        @start="enterDesk()"
        @archives="enterDesk(true)"
        @latest="openLatest"
        @retry="refresh"
        @history="openShelf('letters')"
      />
      <section v-else-if="state && !state.verified" class="workspace">
        <article class="paper account-paper">
          <RouterLink class="back-link" :to="{ name: 'boot' }"
            >← 回到书桌</RouterLink
          >
          <AccountChoices
            v-model="chosenAccount"
            :sources="state.sources"
            :status="state.accountStatus"
            :disabled="busy"
            :pending="!!operation || state.validating"
            :picking="picking"
            :embedded="embedded"
            @prepare="beginPrepare"
            @retry="detect"
            @directory="selectDirectory"
          />
        </article>
      </section>
      <div v-else-if="state?.verified" id="workspace" class="workspace">
        <article v-if="route.name === 'workspace'" class="paper compose-paper">
          <RouterLink class="back-link" :to="{ name: 'boot' }"
            >← 回到书桌</RouterLink
          >
          <button
            v-if="currentTask"
            type="button"
            class="text-link bookmark"
            @click="visitTask(currentTask.id)"
          >
            查看写信进度 →
          </button>
          <RankingPanel
            :key="state.verified.id"
            :rank="state.rank"
            :busy="busy"
            :requesting="operation === 'rank'"
            :quick-unavailable-reason="state.quickUnavailableReason"
            :quick-available="state.quickAvailable"
            :handoff-available="state.handoffAvailable"
            @rank="act({ kind: 'rank', input: $event })"
            @export="exportGroups"
            @error="error = $event"
          >
            <template v-if="archives.length" #archives>
              <button
                class="text-link"
                type="button"
                @click="openShelf('materials')"
              >
                从存档继续
              </button>
            </template>
          </RankingPanel>
        </article>
        <component
          v-else
          :is="Component"
          :tasks="state.tasks"
          :verified="true"
          :busy="busy"
          :recipient="state.verified.label"
          :quick-unavailable-reason="state.quickUnavailableReason"
          :submitting="!!operation"
          :handoff-available="state.handoffAvailable"
          :quick-available="state.quickAvailable"
          @action="onTaskAction"
          @open-session="openSession"
          @refresh="refresh"
        />
      </div>
    </RouterView>
    <dialog
      ref="shelf"
      class="shelf"
      aria-label="我的书架"
      @close="
        shelfOpen = false;
        initialVersion = undefined;
      "
    >
      <template v-if="shelfOpen && state">
        <div class="shelf-tabs">
          <button
            v-if="state.verified"
            :aria-pressed="shelfTab === 'materials'"
            @click="shelfTab = 'materials'"
          >
            材料存档
          </button>
          <button
            :aria-pressed="shelfTab === 'letters'"
            @click="shelfTab = 'letters'"
          >
            历史来信
          </button>
          <button
            v-if="state.verified"
            :aria-pressed="shelfTab === 'tasks'"
            @click="shelfTab = 'tasks'"
          >
            全部记录
          </button>
          <button aria-label="关闭" class="shelf-close" @click="shelf?.close()">
            ×
          </button>
        </div>
        <p v-if="error || statusError" class="notice error" role="alert">
          {{ error || statusError }}
        </p>
        <ArchivesPanel
          v-if="shelfTab === 'materials' && state.verified"
          :archives="archives"
          :busy="busy"
          :quick-unavailable-reason="state.quickUnavailableReason"
          :quick-available="state.quickAvailable"
          :handoff-available="state.handoffAvailable"
          @folder="onTaskAction($event, 'folder')"
          @resume="resume"
          @remove="deleteArchive"
        />
        <TasksPanel
          v-else
          :key="shelfTab"
          :initial-version="initialVersion"
          :tasks="shelfTab === 'tasks' ? state.tasks : state.savedLetters"
          :quick-unavailable-reason="state.quickUnavailableReason"
          :verified="shelfTab === 'tasks' && !!state.verified"
          :history="shelfTab === 'letters'"
          :busy="busy"
          :submitting="!!operation"
          :handoff-available="state.handoffAvailable"
          :quick-available="state.quickAvailable"
          @select-task="shelf?.close()"
          @action="onTaskAction"
          @open-session="openSession"
          @refresh="refresh"
        />
      </template>
    </dialog>

    <dialog
      ref="prepareDialog"
      class="panel prepare-dialog"
      aria-labelledby="prepare-heading"
      aria-describedby="prepare-copy"
      @close="resetPrepare"
      @cancel="operation && $event.preventDefault()"
    >
      <h2 id="prepare-heading">
        {{
          prepareNeedsFile ? "再确认一下读取资料" : "可以翻开这一年的聊天吗？"
        }}
      </h2>
      <div id="prepare-copy" class="prepare-copy">
        <template v-if="prepareNeedsFile">
          <p>
            未能为
            <strong>{{ prepareAccount?.label }}</strong>
            自动取得可用的读取密钥。请确认电脑微信已登录并保持运行，取消后重新点一次；也可以选择这个账号已有的授权配置文件（JSON）。
          </p>
          <p v-if="state?.prepareNotice">{{ state.prepareNotice }}</p>
          <p>
            手动选择的读取配置只在本次服务的内存中使用。没有合适的文件，可以先取消，已写好的信依然可以打开。
          </p>
        </template>
        <template v-else>
          <p>
            同意后，岁末来信会在这台电脑上读取
            <strong>{{ prepareAccount?.label }}</strong>
            的聊天记录。接下来，由你决定看哪段时间、哪些对话和群聊。
          </p>
          <p>
            插件会先只读方式读取微信的进程内存，只识别并逐库校验数据库密钥，不保存或展示其他内存内容。
          </p>
          <p>
            通过校验的
            <strong>密钥会保存在本机插件数据目录</strong
            >，以便下次使用时复用。进入书桌后，<strong>可以点顶部的「注销」删除当前账号的密钥缓存</strong>。收集的聊天文本、阅读笔记和来信会保存在本机。
          </p>
          <p>
            只有选择写信并确认后，材料才会交给模型。使用远程模型时，相关内容可能会发送给模型提供方。
          </p>
        </template>
      </div>
      <input
        id="prepare-file"
        ref="manifestInput"
        type="file"
        accept=".json,application/json"
        aria-label="已有授权读取配置 JSON"
        hidden
        @change="prepareFromFile"
      />
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <div class="prepare-actions">
        <button
          class="button quiet"
          type="button"
          autofocus
          :disabled="!!operation"
          @click="prepareDialog?.close()"
        >
          先等等
        </button>
        <button
          v-if="prepareNeedsFile"
          ref="chooseManifestButton"
          class="button"
          type="button"
          :disabled="!!operation"
          @click="manifestInput?.click()"
        >
          {{ operation === "prepare" ? "正在确认" : "选择配置文件" }}
        </button>
        <button
          v-else
          class="button"
          type="button"
          :disabled="!!operation"
          @click="prepare()"
        >
          {{ operation === "prepare" ? "正在确认" : "同意并继续" }}
        </button>
      </div>
    </dialog>
  </main>
</template>
