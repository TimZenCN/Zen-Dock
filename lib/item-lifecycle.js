import { findItem, removeItem, upsertItem, validateItem } from './config.js';

import { openTargets } from './launch.js';

export class ItemOperationError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

export class ItemLifecycle {
  #removing = new Set();
  #bulkStop = null;

  constructor({ config, services, scripts, logs, changeConfig }) {
    this.config = config;
    this.services = services;
    this.scripts = scripts;
    this.logs = logs;
    this.changeConfig = changeConfig;
  }

  get(id) {
    return findItem(this.config, id);
  }

  requireItem(id) {
    const item = this.get(id);
    if (!item) throw new ItemOperationError(404, '没有这个 item');
    return item;
  }

  runtimeOf(item) {
    if (item.kind === 'service') return this.services.get(item.id);
    if (item.kind === 'script') return this.scripts.get(item.id);
    return null;
  }

  applyConfig(fresh) {
    Object.assign(this.config, fresh);
    this.services.syncItems();
    this.scripts.syncItems();
  }

  #ensureNotRemoving(id) {
    if (this.#removing.has(id)) throw new ItemOperationError(409, '正在删除这个项');
  }

  #ensureLaunchAllowed(id) {
    this.#ensureNotRemoving(id);
    if (this.#bulkStop) throw new ItemOperationError(409, '正在停止全部条目，请稍后重试');
  }

  async save(item) {
    const errors = validateItem(item);
    if (errors.length) throw new ItemOperationError(400, errors.join('；'));
    this.#ensureNotRemoving(item.id);
    await this.changeConfig((config) => upsertItem(config, item));
    return this.get(item.id);
  }

  async remove(id) {
    this.#ensureNotRemoving(id);
    this.requireItem(id);
    this.#removing.add(id);
    try {
      await this.#stopOwnedProcesses(id);
      await this.changeConfig((config) => removeItem(config, id));
      this.logs.clear(id);
    } finally {
      this.#removing.delete(id);
    }
  }

  async launchService(id, { restart = false } = {}) {
    this.#ensureLaunchAllowed(id);
    const item = this.requireItem(id);
    if (this.scripts.hasActive(id)) throw new ItemOperationError(409, '该项仍有脚本运行');
    if (item.kind !== 'service') throw new ItemOperationError(400, '只有 service 能这样启动');
    try {
      return await (restart ? this.services.restart(item) : this.services.start(item));
    } catch (error) {
      throw new ItemOperationError(400, error.message);
    }
  }

  async runScript(id, readValues) {
    this.#ensureLaunchAllowed(id);
    const item = this.requireItem(id);
    if (item.kind !== 'script') throw new ItemOperationError(400, '只有 script 能运行');
    const values = await readValues();
    this.#ensureLaunchAllowed(id);
    if (this.get(id) !== item) throw new ItemOperationError(409, '该项配置已变更，请重试');
    if (this.services.hasActive(id)) throw new ItemOperationError(409, '该项仍有服务运行');
    try {
      return await this.scripts.run(item, values);
    } catch (error) {
      throw new ItemOperationError(400, error.message);
    }
  }

  async openLaunchItem(id) {
    this.#ensureLaunchAllowed(id);
    const item = this.requireItem(id);
    if (item.kind !== 'launch') throw new ItemOperationError(400, '只有文件直启条目能这样打开');
    if (!item.enabled) throw new ItemOperationError(400, '该项已禁用');
    try {
      return await openTargets(item.targets);
    } catch (error) {
      throw new ItemOperationError(400, error.message);
    }
  }

  async stop(id) {
    this.#ensureNotRemoving(id);
    const item = this.get(id);
    if (await this.#stopOwnedProcesses(id, item?.kind)) return;
    if (!item) throw new ItemOperationError(404, '没有这个 item');
    throw new ItemOperationError(400, '这个 item 不能停止');
  }

  async #stopOwnedProcesses(id, kind) {
    const pending = [];
    if (kind === 'service' || this.services.hasActive(id)) pending.push(this.services.stop(id));
    if (kind === 'script' || this.scripts.hasActive(id)) pending.push(this.scripts.stop(id));
    const results = await Promise.allSettled(pending);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw new ItemOperationError(409, failure.reason.message);
    return pending.length > 0;
  }

  stopAll() {
    if (this.#bulkStop) return this.#bulkStop;
    this.#bulkStop = Promise.resolve().then(async () => {
      const services = await this.services.stopAll();
      return [...services, ...(await this.scripts.stopAll())];
    }).finally(() => { this.#bulkStop = null; });
    return this.#bulkStop;
  }
}
