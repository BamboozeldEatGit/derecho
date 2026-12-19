export interface ObsScene {
  sceneName: string;
  sceneUuid: string;
}

export interface ObsSceneItem {
  sceneItemId: number;
  sourceName: string;
  inputKind: string;
  itemKind: string;
  sceneItemEnabled: boolean;
  sceneItemLocked: boolean;
  sceneItemBlendMode: string;
}

export interface ObsState {
  scenes: ObsScene[];
  programSceneUuid: string | null;
  programSceneName: string | null;
  previewSceneUuid: string | null;
  previewSceneName: string | null;
}

interface PendingRequest {
  resolve: (data: any) => void;
  reject: (err: Error) => void;
}

const WS_CLOSE_AUTH_FAILED = 4009;
const WS_CLOSE_UNSUPPORTED_RPC = 4010;

export class ObsWebSocketClient {
  private ws: WebSocket | null = null;
  private pending = new Map<string, PendingRequest>();
  private reqCounter = 0;
  private identified = false;
  private url: string;
  private password: string;
  private onEvent: ((type: string, data: any) => void) | null = null;
  private onStatusChange: ((connected: boolean) => void) | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(url: string, password: string) {
    this.url = url;
    this.password = password;
  }

  setUrl(url: string) { this.url = url; }
  setPassword(password: string) { this.password = password; }

  setOnEvent(cb: (type: string, data: any) => void) { this.onEvent = cb; }
  setOnStatusChange(cb: (connected: boolean) => void) { this.onStatusChange = cb; }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws) this.disconnect();
      this.identified = false;
      this.pending.clear();

      try {
        this.ws = new WebSocket(this.url, "obswebsocket.json");
      } catch (err) {
        reject(err);
        return;
      }

      const timeout = setTimeout(() => {
        reject(new Error("Connection timeout"));
        this.disconnect();
      }, 5000);

      this.ws.onopen = () => {};
      this.ws.onerror = () => {
        clearTimeout(timeout);
        reject(new Error("WebSocket connection error"));
        this.onStatusChange?.(false);
      };
      this.ws.onclose = (ev) => {
        clearTimeout(timeout);
        this.identified = false;
        this.onStatusChange?.(false);
        if (ev.code === WS_CLOSE_AUTH_FAILED) {
          reject(new Error("Authentication failed"));
        } else if (ev.code === WS_CLOSE_UNSUPPORTED_RPC) {
          reject(new Error("Unsupported RPC version"));
        }
      };
      this.ws.onmessage = async (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          await this.handleMessage(msg);
          if (msg.op === 2) {
            clearTimeout(timeout);
            this.onStatusChange?.(true);
            resolve();
          }
        } catch (err: any) {
          clearTimeout(timeout);
          reject(err);
        }
      };
    });
  }

  disconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
    this.identified = false;
    this.pending.clear();
    this.onStatusChange?.(false);
  }

  private async handleMessage(msg: { op: number; d: any }) {
    if (msg.op === 0) {
      await this.handleHello(msg.d);
    } else if (msg.op === 2) {
      this.identified = true;
    } else if (msg.op === 5) {
      this.handleEvent(msg.d);
    } else if (msg.op === 7) {
      this.handleResponse(msg.d);
    }
  }

  private async handleHello(d: any) {
    const rpcVersion = d.rpcVersion ?? 1;
    const auth = d.authentication;

    // Subscribe to ALL event categories so the agent sees everything.
    const EVENT_SUBSCRIPTIONS =
      (1 << 0) | // General
      (1 << 1) | // Scenes
      (1 << 2) | // Items
      (1 << 3) | // Transitions
      (1 << 4) | // Outputs
      (1 << 5) | // SceneItemTransform
      (1 << 6) | // Audio
      (1 << 7);  // Media

    const identify: any = {
      op: 1,
      d: {
        rpcVersion: Math.min(rpcVersion, 1),
        eventSubscriptions: EVENT_SUBSCRIPTIONS,
      },
    };

    if (auth && this.password) {
      const enc = new TextEncoder();
      const pwHash = await crypto.subtle.digest("SHA-256", enc.encode(this.password + auth.salt));
      const secret = btoa(String.fromCharCode(...new Uint8Array(pwHash)));
      const authStr = secret + auth.challenge;
      const authHash = await crypto.subtle.digest("SHA-256", enc.encode(authStr));
      const authChallenge = btoa(String.fromCharCode(...new Uint8Array(authHash)));
      identify.d.authentication = authChallenge;
    } else if (auth && !this.password) {
      identify.d.authentication = "";
    }

    this.ws?.send(JSON.stringify(identify));
  }

  private handleEvent(d: any) {
    this.onEvent?.(d.eventType, d.eventData ?? {});
  }

  private handleResponse(d: any) {
    const reqId = d.requestId;
    const pending = this.pending.get(reqId);
    if (!pending) return;
    this.pending.delete(reqId);
    if (d.requestStatus?.result) {
      pending.resolve(d.responseData ?? {});
    } else {
      pending.reject(new Error(d.requestStatus?.comment ?? "Request failed"));
    }
  }

  /** Low-level request to any obs-websocket v5 request type. This is the
   *  escape hatch that lets an agent call literally any OBS request. */
  sendRequest(requestType: string, requestData?: Record<string, any>): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.ws || !this.identified) {
        reject(new Error("Not connected"));
        return;
      }
      const reqId = `req_${++this.reqCounter}`;
      this.pending.set(reqId, { resolve, reject });
      this.ws.send(JSON.stringify({
        op: 6,
        d: {
          requestType,
          requestId: reqId,
          requestData: requestData ?? {},
        },
      }));
    });
  }

  get isConnected() { return this.ws !== null && this.identified; }

  // =====================================================================
  // GENERAL
  // =====================================================================
  async getVersion() {
    return this.sendRequest("GetVersion");
  }
  async getHotkeyList() {
    return this.sendRequest("GetHotkeyList");
  }
  async triggerHotkeyByName(hotkeyName: string, hotkeyId?: string) {
    return this.sendRequest("TriggerHotkeyByName", { hotkeyName, ...(hotkeyId ? { hotkeyId } : {}) });
  }
  async triggerHotkeyByKeySequence(keySequence: string) {
    return this.sendRequest("TriggerHotkeyByKeySequence", { keySequence });
  }
  async getStats() {
    return this.sendRequest("GetStats");
  }
  async getPersistentData() {
    return this.sendRequest("GetPersistentData");
  }
  async setPersistentData(persistentDataType: string, persistentDataSlot: number, persistentDataValue: string) {
    return this.sendRequest("SetPersistentData", { persistentDataType, persistentDataSlot, persistentDataValue });
  }
  async getProfileList() {
    return this.sendRequest("GetProfileList");
  }
  async setCurrentProfile(profileName: string) {
    return this.sendRequest("SetCurrentProfile", { profileName });
  }
  async getSceneCollectionList() {
    return this.sendRequest("GetSceneCollectionList");
  }
  async setCurrentSceneCollection(sceneCollectionName: string) {
    return this.sendRequest("SetCurrentSceneCollection", { sceneCollectionName });
  }
  async setRecordDirectory(directory: string) {
    return this.sendRequest("SetRecordDirectory", { directory });
  }

  // =====================================================================
  // SCENES
  // =====================================================================
  async getSceneList() {
    const data = await this.sendRequest("GetSceneList");
    return (data.scenes ?? []).map((s: any) => ({
      sceneName: s.sceneName ?? "Unknown",
      sceneUuid: s.sceneUuid ?? s.sceneName ?? crypto.randomUUID(),
    }));
  }
  async createScene(sceneName: string) {
    return this.sendRequest("CreateScene", { sceneName });
  }
  async removeScene(sceneName: string) {
    return this.sendRequest("RemoveScene", { sceneName });
  }
  async setSceneName(sceneName: string, newSceneName: string) {
    return this.sendRequest("SetSceneName", { sceneName, newSceneName });
  }
  async getSceneItemList(sceneName: string) {
    const data = await this.sendRequest("GetSceneItemList", { sceneName });
    return data.sceneItems ?? [];
  }
  async getSceneItemId(sceneName: string, sourceName: string) {
    const data = await this.sendRequest("GetSceneItemId", { sceneName, sourceName });
    return data.sceneItemId;
  }
  async createSceneItem(sceneName: string, sourceName: string) {
    const data = await this.sendRequest("CreateSceneItem", { sceneName, sourceName });
    return data.sceneItemId;
  }
  async removeSceneItem(sceneName: string, sceneItemId: number) {
    return this.sendRequest("RemoveSceneItem", { sceneName, sceneItemId });
  }
  async setSceneItemEnabled(sceneName: string, sceneItemId: number, sceneItemEnabled: boolean) {
    return this.sendRequest("SetSceneItemEnabled", { sceneName, sceneItemId, sceneItemEnabled });
  }
  async setSceneItemLock(sceneName: string, sceneItemId: number, sceneItemLocked: boolean) {
    return this.sendRequest("SetSceneItemLock", { sceneName, sceneItemId, sceneItemLocked });
  }
  async setSceneItemTransform(sceneName: string, sceneItemId: number, transform: Record<string, any>) {
    return this.sendRequest("SetSceneItemTransform", { sceneName, sceneItemId, sceneItemTransform: transform });
  }
  async getSceneItemTransform(sceneName: string, sceneItemId: number) {
    return this.sendRequest("GetSceneItemTransform", { sceneName, sceneItemId });
  }
  async setSceneItemIndex(sceneName: string, sceneItemId: number, sceneItemIndex: number) {
    return this.sendRequest("SetSceneItemIndex", { sceneName, sceneItemId, sceneItemIndex });
  }
  async setCurrentProgramScene(sceneUuid: string, sceneName?: string): Promise<void> {
    await this.sendRequest("SetCurrentProgramScene", { sceneUuid, ...(sceneName ? { sceneName } : {}) });
  }
  async getCurrentProgramScene(): Promise<{ sceneName: string; sceneUuid: string } | null> {
    const data = await this.sendRequest("GetCurrentProgramScene");
    const sceneName = data.currentProgramSceneName ?? data.sceneName;
    const sceneUuid = data.currentProgramSceneUuid ?? data.sceneUuid;
    if (sceneName) {
      return { sceneName, sceneUuid: sceneUuid ?? sceneName };
    }
    return null;
  }
  async getCurrentPreviewScene(): Promise<{ sceneName: string; sceneUuid: string } | null> {
    const data = await this.sendRequest("GetCurrentPreviewScene");
    const sceneName = data.currentPreviewSceneName ?? data.sceneName;
    const sceneUuid = data.currentPreviewSceneUuid ?? data.sceneUuid;
    if (sceneName) {
      return { sceneName, sceneUuid: sceneUuid ?? sceneName };
    }
    return null;
  }
  async setCurrentPreviewScene(sceneName: string) {
    await this.sendRequest("SetCurrentPreviewScene", { sceneName });
  }

  // =====================================================================
  // INPUTS
  // =====================================================================
  async getInputList(sceneName?: string) {
    const data = await this.sendRequest("GetInputList", sceneName ? { sceneName } : {});
    return data.inputs ?? [];
  }
  async getInputSettings(inputUuid?: string, inputName?: string) {
    return this.sendRequest("GetInputSettings", {
      ...(inputUuid ? { inputUuid } : {}),
      ...(inputName ? { inputName } : {}),
    });
  }
  async setInputSettings(inputUuid: string, inputSettings: Record<string, any>, overlay?: boolean) {
    return this.sendRequest("SetInputSettings", { inputUuid, inputSettings, overlay });
  }
  async createInput(inputName: string, inputKind: string, inputSettings: Record<string, any>, sceneName?: string) {
    const data = await this.sendRequest("CreateInput", {
      inputName,
      inputKind,
      inputSettings,
      ...(sceneName ? { sceneName } : {}),
    });
    return data.inputUuid ?? data.sourceUuid;
  }
  async removeInput(inputUuid: string) {
    return this.sendRequest("RemoveInput", { inputUuid });
  }
  async getInputDefaultSettings(inputKind: string) {
    return this.sendRequest("GetInputDefaultSettings", { inputKind });
  }
  async setInputMute(inputUuid: string, inputMute: boolean) {
    return this.sendRequest("SetInputMute", { inputUuid, inputMute });
  }
  async toggleInputMute(inputUuid: string) {
    return this.sendRequest("ToggleInputMute", { inputUuid });
  }
  async setInputVolume(inputUuid: string, inputVolume: number) {
    return this.sendRequest("SetInputVolume", { inputUuid, inputVolume });
  }
  async getInputVolume(inputUuid: string) {
    return this.sendRequest("GetInputVolume", { inputUuid });
  }
  async setInputAudioMonitorType(inputUuid: string, monitorType: string) {
    return this.sendRequest("SetInputAudioMonitorType", { inputUuid, monitorType });
  }
  async setInputShowName(inputUuid: string, inputShowName: boolean) {
    return this.sendRequest("SetInputShowName", { inputUuid, inputShowName });
  }
  async setInputVisibility(sceneName: string, sceneItemId: number, inputVisible: boolean) {
    return this.sendRequest("SetInputVisibility", { sceneName, sceneItemId, inputVisible });
  }
  async restartInput(inputUuid: string) {
    return this.sendRequest("RestartInput", { inputUuid });
  }
  async refreshBrowserInput(inputUuid: string) {
    return this.sendRequest("PressInputPropertiesButton", { inputUuid, propertyName: "refreshnocache" });
  }
  async pressInputPropertiesButton(inputUuid: string, propertyName: string) {
    return this.sendRequest("PressInputPropertiesButton", { inputUuid, propertyName });
  }

  // =====================================================================
  // TRANSITIONS
  // =====================================================================
  async getSceneTransitionList() {
    const data = await this.sendRequest("GetSceneTransitionList");
    return (data.transitions ?? []).map((t: any) => ({
      transitionName: t.transitionName ?? "Unknown",
      transitionKind: t.transitionKind ?? "",
    }));
  }
  async getCurrentSceneTransition(): Promise<{ transitionName: string; transitionDuration: number }> {
    const data = await this.sendRequest("GetCurrentSceneTransition");
    return {
      transitionName: data.transitionName ?? "Cut",
      transitionDuration: data.transitionDuration ?? 300,
    };
  }
  async setCurrentSceneTransition(transitionName: string): Promise<void> {
    await this.sendRequest("SetCurrentSceneTransition", { transitionName });
  }
  async setCurrentSceneTransitionDuration(transitionDuration: number): Promise<void> {
    await this.sendRequest("SetCurrentSceneTransitionDuration", { transitionDuration });
  }
  async triggerStudioModeTransition(): Promise<void> {
    await this.sendRequest("TriggerStudioModeTransition", {});
  }
  async setPreviewScene(sceneName: string) {
    return this.sendRequest("SetCurrentPreviewScene", { sceneName });
  }
  async setProgramScene(sceneName: string) {
    return this.sendRequest("SetCurrentProgramScene", { sceneName });
  }

  // =====================================================================
  // OUTPUTS
  // =====================================================================
  async getOutputList() {
    const data = await this.sendRequest("GetOutputList");
    return data.outputs ?? [];
  }
  async getOutputStatus(outputName: string) {
    return this.sendRequest("GetOutputStatus", { outputName });
  }
  async startOutput(outputName: string) {
    return this.sendRequest("StartOutput", { outputName });
  }
  async stopOutput(outputName: string) {
    return this.sendRequest("StopOutput", { outputName });
  }

  // =====================================================================
  // RECORDING
  // =====================================================================
  async getRecordStatus() {
    return this.sendRequest("GetRecordStatus");
  }
  async startRecord() {
    return this.sendRequest("StartRecord");
  }
  async stopRecord() {
    return this.sendRequest("StopRecord");
  }
  async pauseRecord() {
    return this.sendRequest("PauseRecord");
  }
  async resumeRecord() {
    return this.sendRequest("ResumeRecord");
  }

  // =====================================================================
  // STREAMING
  // =====================================================================
  async getStreamStatus() {
    return this.sendRequest("GetStreamStatus");
  }
  async startStream() {
    return this.sendRequest("StartStream");
  }
  async stopStream() {
    return this.sendRequest("StopStream");
  }

  // =====================================================================
  // REPLAY BUFFER
  // =====================================================================
  async getReplayBufferStatus() {
    return this.sendRequest("GetReplayBufferStatus");
  }
  async startReplayBuffer() {
    return this.sendRequest("StartReplayBuffer");
  }
  async stopReplayBuffer() {
    return this.sendRequest("StopReplayBuffer");
  }
  async saveReplayBuffer() {
    return this.sendRequest("SaveReplayBuffer");
  }

  // =====================================================================
  // MEDIA
  // =====================================================================
  async getMediaInputActionStatus(inputUuid: string) {
    return this.sendRequest("GetMediaInputActionStatus", { inputUuid });
  }
  async triggerMediaInputAction(inputUuid: string, mediaAction: string) {
    return this.sendRequest("TriggerMediaInputAction", { inputUuid, mediaAction });
  }

  // =====================================================================
  // FILTERS
  // =====================================================================
  async getSourceFilterList(sourceName: string) {
    const data = await this.sendRequest("GetSourceFilterList", { sourceName });
    return data.sourceFilters ?? [];
  }
  async createSourceFilter(sourceName: string, filterName: string, filterKind: string, filterSettings: Record<string, any>) {
    return this.sendRequest("CreateSourceFilter", { sourceName, filterName, filterKind, filterSettings });
  }
  async removeSourceFilter(sourceName: string, filterName: string) {
    return this.sendRequest("RemoveSourceFilter", { sourceName, filterName });
  }
  async setSourceFilterSettings(sourceName: string, filterName: string, filterSettings: Record<string, any>) {
    return this.sendRequest("SetSourceFilterSettings", { sourceName, filterName, filterSettings });
  }
  async setSourceFilterIndex(sourceName: string, filterName: string, filterIndex: number) {
    return this.sendRequest("SetSourceFilterIndex", { sourceName, filterName, filterIndex });
  }

  // =====================================================================
  // SCENE ITEMS / TRANSFORM
  // =====================================================================
  async setSceneItemBlendMode(sceneName: string, sceneItemId: number, blendMode: string) {
    return this.sendRequest("SetSceneItemBlendMode", { sceneName, sceneItemId, blendMode });
  }
}
