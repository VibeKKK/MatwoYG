// 空壳：只有形状，任何调用都抛
class FixedCircularBuffer { constructor(){ this.bottom=0; this.top=0; this.list=[]; this.next=null } isEmpty(){ throw new Error("未实现") } isFull(){ throw new Error("未实现") } push(){ throw new Error("未实现") } shift(){ throw new Error("未实现") } }
module.exports = class FixedQueue { constructor(){ this.head=this.tail=new FixedCircularBuffer() } isEmpty(){ throw new Error("未实现") } push(){ throw new Error("未实现") } shift(){ throw new Error("未实现") } };
