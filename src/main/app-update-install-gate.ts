/** Short-lived admission barrier for the user-confirmed installer, never a task timeout. */
export class AppUpdateInstallGate {
  #operations = 0;
  #locked = false;

  async run<T>(operation: () => T | Promise<T>): Promise<T> {
    if (this.#locked) throw new Error("正在准备安装应用更新，请等待更新完成后再操作");
    this.#operations += 1;
    try { return await operation(); }
    finally { this.#operations -= 1; }
  }

  acquire(): () => void {
    if (this.#locked) throw new Error("应用更新安装已在进行中");
    if (this.#operations > 0) throw new Error("仍有应用操作正在处理，未安装更新；请等待完成后重试");
    this.#locked = true;
    return () => { this.#locked = false; };
  }
}
