// 关联整个文件的示例：linkfile + readwrite="rw" 保存后整文件覆盖
export class Player {
  constructor() {
    this.hp = 100
    this.speed = 320
  }

  move(dx, dy) {
    this.x += dx
    this.y += dy
  }
}
