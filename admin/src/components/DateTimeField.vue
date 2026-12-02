<script setup lang="ts">
import { computed, ref } from "vue";
import { currentUser } from "../api";
import AppIcon from "./AppIcon.vue";
import FormModal from "./FormModal.vue";
const props = withDefaults(
  defineProps<{
    modelValue: string;
    id: string;
    label: string;
    presets?: string[];
    error?: string;
    required?: boolean;
    schedule?: boolean;
  }>(),
  { presets: () => [], error: "", required: false },
);
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
const historyKey = computed(() =>
  JSON.stringify([
    "wildboy-common-times",
    currentUser.value?.id ?? "",
    props.id,
  ]),
);
const timeCounts = ref<Record<string, number>>({});
function loadTimeCounts() {
  try {
    const stored = JSON.parse(localStorage.getItem(historyKey.value) || "{}");
    timeCounts.value = Object.fromEntries(
      Object.entries(stored ?? {}).filter(
        ([time, count]) =>
          /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) &&
          typeof count === "number" &&
          Number.isSafeInteger(count) &&
          count > 0,
      ),
    ) as Record<string, number>;
  } catch {
    // The picker remains usable when browser storage is unavailable.
  }
}
loadTimeCounts();
const commonTimes = computed(() =>
  [...new Set([...props.presets, ...Object.keys(timeCounts.value)])]
    .sort(
      (first, second) =>
        (timeCounts.value[second] ?? 0) - (timeCounts.value[first] ?? 0),
    )
    .slice(0, Math.max(6, props.presets.length)),
);
function rememberTime(time: string) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return;
  loadTimeCounts();
  timeCounts.value[time] = (timeCounts.value[time] ?? 0) + 1;
  try {
    localStorage.setItem(historyKey.value, JSON.stringify(timeCounts.value));
  } catch {
    // Keep the current ranking in memory if it cannot be saved.
  }
}
const datePart = computed({
  get: () =>
    /^\d{4}-\d{2}-\d{2}/.test(props.modelValue)
      ? props.modelValue.slice(0, 10)
      : "",
  set: (value: string) => {
    emit(
      "update:modelValue",
      value || timePart.value ? `${value}T${timePart.value}` : "",
    );
  },
});
const timePart = computed({
  get: () =>
    /T\d{2}:\d{2}$/.test(props.modelValue) ? props.modelValue.slice(-5) : "",
  set: (value: string) => {
    rememberTime(value);
    emit(
      "update:modelValue",
      datePart.value || value ? `${datePart.value}T${value}` : "",
    );
  },
});
const weekdayFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  weekday: "short",
});
const weekday = computed(() => {
  const value = Date.parse(`${datePart.value}T12:00:00+08:00`);
  return Number.isFinite(value) ? weekdayFormat.format(value) : "";
});
const picker = ref(false);
const draftDate = ref("");
const calendarDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const today = ref(calendarDateFormat.format(new Date()));
const visibleMonth = ref(today.value.slice(0, 7));
const draftHour = ref("09");
const draftMinute = ref("00");
const hours = Array.from({ length: 24 }, (_, hour) =>
  String(hour).padStart(2, "0"),
);
const minuteOptions = Array.from({ length: 60 }, (_, minute) =>
  String(minute).padStart(2, "0"),
);
const draftTime = computed(() => `${draftHour.value}:${draftMinute.value}`);
const years = computed(() => {
  const current = Number(today.value.slice(0, 4)),
    chosen = Number(visibleMonth.value.slice(0, 4));
  return [
    ...new Set([
      ...Array.from({ length: 11 }, (_, i) => current - 5 + i),
      chosen,
    ]),
  ].sort((a, b) => a - b);
});
function jumpMonth(event: Event, unit: "year" | "month") {
  const value = (event.target as HTMLSelectElement).value;
  visibleMonth.value =
    unit === "year"
      ? value + visibleMonth.value.slice(4)
      : visibleMonth.value.slice(0, 5) + value;
}
const monthLabel = computed(() => {
  const [year, month] = visibleMonth.value.split("-").map(Number);
  return `${year} 年 ${month} 月`;
});
const calendarDays = computed(() => {
  const [year, month] = visibleMonth.value.split("-").map(Number);
  if (!year || !month) return [];
  const first = Date.UTC(year, month - 1, 1);
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, index) => {
    const day = new Date(first + (index - offset) * 86400000);
    const value = day.toISOString().slice(0, 10);
    return {
      value,
      day: day.getUTCDate(),
      inMonth: day.getUTCMonth() === month - 1,
    };
  });
});
function openPicker(event: Event) {
  // Pointer presses avoid the native picker; focus the actual opener before mounting the dialog.
  (event.currentTarget as HTMLInputElement).focus({ preventScroll: true });
  today.value = calendarDateFormat.format(new Date());
  draftDate.value = datePart.value || today.value;
  visibleMonth.value = draftDate.value.slice(0, 7);
  loadTimeCounts();
  const current = timePart.value || commonTimes.value[0] || "09:00";
  [draftHour.value, draftMinute.value] = current.split(":");
  picker.value = true;
}
function changeMonth(offset: number) {
  const [year, month] = visibleMonth.value.split("-").map(Number);
  visibleMonth.value = new Date(Date.UTC(year, month - 1 + offset, 1))
    .toISOString()
    .slice(0, 7);
}
function selectDate(value: string) {
  draftDate.value = value;
  visibleMonth.value = value.slice(0, 7);
}
function selectTime(value: string) {
  [draftHour.value, draftMinute.value] = value.split(":");
}
function apply() {
  if (!draftDate.value) return;
  rememberTime(draftTime.value);
  emit("update:modelValue", `${draftDate.value}T${draftTime.value}`);
  picker.value = false;
}
</script>
<template>
  <div class="datetime-field" :class="{ 'schedule-date': schedule }">
    <label class="datetime-label" :for="id">
      <AppIcon v-if="!schedule" name="calendar" :size="16" />
      <span
        >{{ label }} <span v-if="required" class="required-mark">*</span></span
      >
    </label>
    <div class="datetime-inputs">
      <div class="date-control">
        <span v-if="schedule" class="date-display" aria-hidden="true">
          <strong :class="{ 'no-date': !datePart }">{{
            datePart ? datePart.replaceAll("-", ".") : "选择日期"
          }}</strong>
          <small>{{ weekday }}</small>
          <AppIcon name="calendar" :size="18" />
        </span>
        <input
          :id="id"
          v-model="datePart"
          class="datetime-date"
          type="date"
          :readonly="!schedule"
          placeholder="选择日期"
          aria-haspopup="dialog"
          :aria-required="required ? 'true' : undefined"
          @mousedown.prevent
          @click.prevent="openPicker"
          @keydown.enter.prevent="openPicker"
          @keydown.space.prevent="openPicker"
        />
      </div>
      <div class="time-entry">
        <label v-if="schedule" class="schedule-caption" :for="`${id}-time`"
          >时分</label
        >
        <div class="time-control">
          <span v-if="schedule" class="time-display" aria-hidden="true">
            <AppIcon name="clock" :size="16" />{{ timePart || "选择时间" }}
          </span>
          <input
            :id="`${id}-time`"
            v-model="timePart"
            class="datetime-time"
            type="time"
            :readonly="!schedule"
            placeholder="选择时间"
            aria-haspopup="dialog"
            :aria-label="`${label}的具体时间`"
            :aria-required="required ? 'true' : undefined"
            @mousedown.prevent
            @click.prevent="openPicker"
            @keydown.enter.prevent="openPicker"
            @keydown.space.prevent="openPicker"
          />
        </div>
      </div>
    </div>
    <div v-if="commonTimes.length" class="time-presets" aria-label="常用时间">
      <span class="schedule-caption">快捷选择</span>
      <div class="preset-options">
        <button
          v-for="preset in commonTimes"
          :key="preset"
          type="button"
          class="time-preset"
          :class="{ 'is-active': timePart === preset }"
          :aria-pressed="timePart === preset"
          :disabled="!datePart"
          :title="datePart ? undefined : '请先选择日期'"
          @click="timePart = preset"
        >
          {{ preset }}
        </button>
      </div>
    </div>
    <small class="field-error">{{ error }}</small>
    <FormModal v-if="picker" size="lg" @close="picker = false">
      <template #title><h2>选择日期和时间</h2></template>
      <p class="muted">
        {{ label.includes("北京时间") ? label : label + "（北京时间）" }}
      </p>
      <div class="date-time-picker">
        <div class="calendar-picker">
          <div class="calendar-toolbar">
            <button
              type="button"
              class="secondary month-button"
              aria-label="上个月"
              @click="changeMonth(-1)"
            >
              <AppIcon name="back" :size="16" />
            </button>
            <div class="action-row" :aria-label="monthLabel">
              <select
                aria-label="年份"
                :value="visibleMonth.slice(0, 4)"
                @change="jumpMonth($event, 'year')"
              >
                <option v-for="year in years" :key="year" :value="year">
                  {{ year }} 年
                </option>
              </select>
              <select
                aria-label="月份"
                :value="visibleMonth.slice(5)"
                @change="jumpMonth($event, 'month')"
              >
                <option
                  v-for="month in 12"
                  :key="month"
                  :value="String(month).padStart(2, '0')"
                >
                  {{ month }} 月
                </option>
              </select>
            </div>
            <button
              type="button"
              class="secondary month-button"
              aria-label="下个月"
              @click="changeMonth(1)"
            >
              <AppIcon name="arrow" :size="16" />
            </button>
          </div>
          <div class="calendar-weekdays" aria-hidden="true">
            <span
              v-for="weekday in ['一', '二', '三', '四', '五', '六', '日']"
              :key="weekday"
            >
              {{ weekday }}
            </span>
          </div>
          <div class="calendar-grid">
            <button
              v-for="day in calendarDays"
              :key="day.value"
              type="button"
              class="calendar-day"
              :class="{
                'is-outside': !day.inMonth,
                'is-selected': draftDate === day.value,
                'is-today': today === day.value,
              }"
              :aria-label="day.value"
              :aria-pressed="draftDate === day.value"
              @click="selectDate(day.value)"
            >
              {{ day.day }}
            </button>
          </div>
          <div class="calendar-footer">
            <button
              type="button"
              class="text-button"
              @click="selectDate(today)"
            >
              今天
            </button>
          </div>
        </div>
        <div class="time-picker">
          <p v-if="commonTimes.length" class="picker-section-label">常用时间</p>
          <div v-if="commonTimes.length" class="time-choice-grid">
            <button
              v-for="preset in commonTimes"
              :key="preset"
              type="button"
              class="time-choice"
              :class="{ 'is-active': draftTime === preset }"
              @click="selectTime(preset)"
            >
              {{ preset }}
            </button>
          </div>
          <div class="custom-time">
            <p class="picker-section-label">自定义时间</p>
            <div class="custom-time-selects">
              <label>
                小时
                <select v-model="draftHour" aria-label="选择小时">
                  <option v-for="hour in hours" :key="hour" :value="hour">
                    {{ hour }} 时
                  </option>
                </select>
              </label>
              <span>:</span>
              <label>
                分钟
                <select v-model="draftMinute" aria-label="选择分钟">
                  <option
                    v-for="minute in minuteOptions"
                    :key="minute"
                    :value="minute"
                  >
                    {{ minute }} 分
                  </option>
                </select>
              </label>
            </div>
          </div>
        </div>
      </div>
      <div class="dialog-actions">
        <button
          v-if="schedule && modelValue"
          type="button"
          class="text-button clear-schedule"
          @click="
            emit('update:modelValue', '');
            picker = false;
          "
        >
          清空时间
        </button>
        <button type="button" class="secondary" @click="picker = false">
          取消
        </button>
        <button
          type="button"
          class="primary"
          :disabled="!draftDate"
          @click="apply"
        >
          应用
        </button>
      </div>
    </FormModal>
  </div>
</template>
<style scoped>
.datetime-field {
  margin-bottom: 18px;
}
.datetime-label {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 8px;
  color: var(--admin-body);
  font-size: 13px;
}
.datetime-label .app-icon {
  color: var(--admin-muted);
}
.datetime-label > span {
  color: var(--admin-body);
}
.required-mark {
  color: var(--rf-danger);
  font-weight: 600;
}
.datetime-inputs {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(118px, 0.65fr);
  gap: 10px;
}
.date-control,
.time-entry,
.time-control,
.preset-options {
  display: contents;
}
.datetime-inputs input {
  min-height: 44px;
  margin: 0;
  background: #ffffff;
  cursor: pointer;
}
.datetime-inputs input:hover {
  border-color: var(--rf-line);
}
.datetime-date,
.datetime-time {
  min-width: 0;
}
.datetime-time {
  font-variant-numeric: tabular-nums;
}
.time-presets {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 9px;
}
.time-presets > span {
  margin-right: 2px;
  color: var(--admin-muted);
  font-size: 11px;
}
.time-preset {
  min-height: 30px;
  padding: 3px 10px;
  border: 1px solid var(--admin-line);
  border-radius: 8px;
  color: var(--admin-muted);
  background: #ffffff;
  box-shadow: none;
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.time-preset:hover:not(:disabled) {
  color: var(--rf-primary-text);
  border-color: var(--rf-line);
  background: var(--admin-tint);
}
.time-preset.is-active {
  color: var(--rf-primary-text);
  border-color: var(--rf-line);
  background: var(--admin-tint);
  font-weight: 650;
}
.datetime-field .field-error {
  margin-top: 6px;
}
.schedule-date {
  display: grid;
  grid-template-columns: minmax(82px, 0.85fr) minmax(0, 1.55fr);
  align-content: start;
  align-items: start;
  column-gap: 10px;
  min-width: 0;
  margin: 0;
  padding: 4px clamp(14px, 1.8cqw, 27px);
}
.schedule-date .datetime-label,
.schedule-date .date-control,
.schedule-date .field-error {
  grid-column: 1 / -1;
}
.schedule-date .datetime-label {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}
.schedule-date .datetime-inputs {
  display: contents;
}
.schedule-date .date-control,
.schedule-date .time-control {
  display: block;
  position: relative;
  min-width: 0;
}
.schedule-date .date-control {
  border-bottom: 1px solid #b8cbb8;
  margin-bottom: 13px;
}
.date-display,
.time-display {
  display: flex;
  align-items: center;
  gap: 8px;
  font-variant-numeric: tabular-nums;
  color: var(--rf-ink);
}
.date-display {
  min-height: 52px;
}
.date-display strong {
  font:
    600 clamp(24px, 2.55cqw, 36px)/1.15 "Segoe UI",
    sans-serif;
  letter-spacing: -0.035em;
}
.date-display strong.no-date {
  font-family: inherit;
  font-size: 20px;
  font-weight: 550;
  letter-spacing: 0;
  color: var(--rf-muted);
}
.date-display small {
  color: #40634c;
  font-size: 13px;
  white-space: nowrap;
}
.date-display .app-icon {
  margin-inline-start: auto;
  color: #52745c;
}
.schedule-date .time-entry,
.schedule-date .time-presets {
  display: grid;
  gap: 5px;
  margin: 0;
  min-width: 0;
}
.schedule-date .schedule-caption {
  display: block;
  margin: 0;
  color: #52675b;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.55;
}
.schedule-date .time-control,
.schedule-date .preset-options {
  border: 1px solid #afc6b3;
  border-radius: 6px;
  background: white;
}
.time-display {
  min-height: 42px;
  padding-inline: 9px;
  font-size: 16px;
  font-weight: 600;
}
.time-display .app-icon {
  color: #52745c;
}
.schedule-date .datetime-inputs input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  margin: 0;
  border: 0;
  border-radius: 5px;
  opacity: 0;
  cursor: pointer;
  font-size: 16px;
  font-variant-numeric: tabular-nums;
}
.schedule-date .datetime-inputs input:focus-visible {
  opacity: 1;
  outline: 2px solid var(--rf-primary);
  outline-offset: 2px;
}
.schedule-date .preset-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-content: start;
}
.schedule-date .time-preset {
  min-width: 0;
  min-height: 42px;
  margin: 0;
  padding: 0 1px;
  border: 3px solid transparent;
  border-radius: 7px;
  color: var(--rf-ink);
  background: transparent;
  font-size: 13px;
}
.schedule-date .time-preset:hover:not(:disabled) {
  background: #eaf4e7 padding-box;
}
.schedule-date .time-preset.is-active {
  color: white;
  background: #247a52 padding-box;
}
.schedule-date .time-preset.is-active:hover:not(:disabled) {
  background: #1e6846 padding-box;
}
.clear-schedule {
  margin-inline-end: auto;
}
@container activity-schedule (max-width: 745px) {
  .schedule-date {
    padding: 14px 16px;
  }
  .schedule-date .date-control {
    margin-bottom: 8px;
  }
  .date-display {
    min-height: 45px;
  }
}
.date-time-picker {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  gap: 24px;
}
@media (max-width: 700px) {
  .date-time-picker {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
}
.calendar-toolbar {
  display: grid;
  grid-template-columns: 36px 1fr 36px;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
  text-align: center;
}
.calendar-toolbar strong {
  font-size: 16px;
  font-variant-numeric: tabular-nums;
}
.month-button {
  width: 36px;
  min-height: 36px;
  padding: 0;
}
.calendar-weekdays,
.calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 5px;
}
.calendar-weekdays {
  margin-bottom: 6px;
  color: var(--admin-muted);
  font-size: 11px;
  text-align: center;
}
.calendar-day {
  min-width: 0;
  min-height: 38px;
  padding: 0;
  border-radius: 9px;
  color: var(--admin-body);
  background: transparent;
  font-size: 12px;
  font-weight: 500;
  box-shadow: none;
}
.calendar-day:hover {
  color: var(--rf-primary-text);
  background: var(--admin-tint);
}
.calendar-day.is-outside {
  color: var(--rf-line);
}
.calendar-day.is-today {
  box-shadow: inset 0 0 0 1px var(--rf-muted);
}
.calendar-day.is-selected {
  color: #ffffff;
  background: var(--admin-primary);
  box-shadow: none;
}
.calendar-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 14px;
  margin-top: 12px;
  border-top: 1px solid var(--admin-hairline);
}
.calendar-footer > span {
  color: var(--admin-muted);
  font-size: 11px;
}
.picker-section-label {
  margin: 0 0 10px;
  color: var(--admin-muted);
  font-size: 12px;
  font-weight: 600;
}
.time-choice-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.time-choice {
  min-height: 52px;
  border: 1px solid var(--admin-line);
  color: var(--admin-ink);
  background: #ffffff;
  box-shadow: none;
  font-size: 17px;
  font-variant-numeric: tabular-nums;
}
.time-choice:hover,
.time-choice.is-active {
  color: var(--rf-primary-text);
  border-color: var(--rf-muted);
  background: var(--admin-tint);
}
.custom-time {
  padding-top: 20px;
  margin-top: 22px;
  border-top: 1px solid var(--admin-hairline);
}
.custom-time-selects {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: end;
  gap: 12px;
}
.custom-time-selects > span {
  padding-bottom: 10px;
  color: var(--admin-muted);
  font-size: 20px;
}
.custom-time-selects label {
  margin: 0;
  font-size: 12px;
}
.custom-time-selects select {
  margin-top: 6px;
}
.confirm-time {
  margin-top: 18px;
}
@media (max-width: 720px) {
  .calendar-day {
    min-height: 42px;
  }
}
@media (max-width: 420px) {
  .datetime-inputs {
    grid-template-columns: minmax(0, 1.2fr) minmax(104px, 0.8fr);
    gap: 8px;
  }
  .datetime-inputs input {
    padding-inline: 9px;
    font-size: 12px;
  }
  .calendar-weekdays,
  .calendar-grid {
    gap: 3px;
  }
  .calendar-toolbar {
    gap: 8px;
    margin-bottom: 8px;
  }
  .calendar-toolbar .action-row select {
    margin-bottom: 0;
  }
  .calendar-day {
    min-height: 37px;
    font-size: 11px;
  }
  .calendar-footer {
    padding-top: 4px;
    margin-top: 6px;
  }
  .date-time-picker {
    gap: 10px;
  }
  .custom-time {
    padding-top: 8px;
    margin-top: 8px;
  }
  .time-choice-grid {
    gap: 8px;
  }
  .time-choice {
    min-height: 48px;
    font-size: 15px;
  }
}
</style>
