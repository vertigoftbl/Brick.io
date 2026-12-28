// Brick.io authoritative server: the client only ever sends a direction.
const http=require('http'),fs=require('fs'),path=require('path'),{Server}=require('socket.io');
const CAP=+process.env.CAPACITY||50, PORT=+process.env.PORT||3000, REGION=process.env.REGION||'Local', ORIGIN=process.env.ORIGIN||'*';
const HALF=180, GRID=37, FOOD=GRID*GRID, RARE=+process.env.RARE||45, crypto=require('crypto'), NAME=/^[A-Za-z0-9_]{3,16}$/;
const web=http.createServer((q,r)=>{
  const u=q.url.split('?')[0];
  if(u!=='/'&&u!=='/index.html'){r.writeHead(404);return r.end();}
  fs.readFile(path.join(__dirname,'index.html'),(e,d)=>{r.writeHead(e?500:200,{'content-type':'text/html; charset=utf-8'});r.end(d||'');});
});
const io=new Server(web,{cors:{origin:ORIGIN},maxHttpBufferSize:2000});
const rooms=new Map(), names=new Map(); let nextRoom=1;
const rnd=()=>Math.round((Math.random()*2-1)*(HALF-3)*10)/10;
// One slot per grid cell keeps bricks evenly spread
const food=i=>{const c=(HALF*2-6)/GRID,at=n=>Math.round((3-HALF+(n+Math.random())*c)*10)/10;return[at(i%GRID),at(i/GRID|0),Math.random()*6|0,Math.random()<1/RARE?1:0];};
const newCode=()=>Array.from({length:8},()=>'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(32)]).join('');
function makeRoom(extra){const r={id:nextRoom++,cap:CAP,players:new Map(),food:Array.from({length:FOOD},(_,i)=>food(i)),due:[],...extra};rooms.set(r.id,r);return r;}
function findRoom(){
  let best=null;
  for(const r of rooms.values()) if(!r.code&&r.players.size<r.cap&&(!best||r.players.size>best.players.size)) best=r;
  return best||makeRoom();
}
function remove(p){
  p.room.players.delete(p.id); names.delete(p.key);
  if(p.socket){p.socket.data.p=null;p.socket.leave('r'+p.room.id);}
  if(!p.room.players.size) rooms.delete(p.room.id);
}
function welcome(p){
  p.socket.data.p=p; p.socket.join('r'+p.room.id);
  p.socket.emit('joined',{id:p.id,token:p.token,room:p.room.id,region:REGION,code:p.room.code,title:p.room.title,half:HALF,food:p.room.food});
}
io.on('connection',s=>{
  s.on('check',(n,cb)=>{if(typeof cb==='function')cb(NAME.test(n)&&!names.has(String(n).toLowerCase()));});
  s.on('join',m=>{
    if(s.data.p)return;
    const {name,color,token,code,create}=m||{};
    if(!NAME.test(name))return s.emit('refused','Use 3 to 16 letters, numbers or underscores.');
    const key=name.toLowerCase(), old=names.get(key);
    if(old){
      if(token&&old.token===token){
        if(old.socket&&old.socket!==s){old.socket.data.p=null;old.socket.disconnect(true);}
        old.socket=s;old.gone=0;return welcome(old);}
      return s.emit('refused','That username is taken.');
    }
    let room;
    if(create){
      room=makeRoom({code:newCode(),title:String(create.title||'').replace(/[^\w ]/g,'').slice(0,24)||name+' server',cap:Math.max(2,Math.min(CAP,create.cap|0||CAP))});
    }else if(code){
      const now=Date.now();s.data.tries=(s.data.tries||[]).filter(t=>now-t<30000);
      if(s.data.tries.length>=6)return s.emit('refused','Too many attempts. Wait 30 seconds.');
      room=[...rooms.values()].find(r=>r.code===String(code).toUpperCase());
      if(!room){s.data.tries.push(now);return s.emit('refused','No active server has that code.');}
      if(room.players.size>=room.cap)return s.emit('refused','That server is full.');
    }else room=findRoom();
    const p={id:require('crypto').randomUUID().slice(0,8),token:require('crypto').randomUUID(),socket:s,name,key,
      color:/^#[0-9a-f]{6}$/i.test(color)?color:'#e3000b',room,x:rnd(),z:rnd(),vx:0,vz:0,ix:0,iz:0,h:1,c:0,got:0,kills:0,safe:Date.now()+3000,gone:0};
    p.room.players.set(p.id,p); names.set(key,p); welcome(p);
  });
  s.on('input',m=>{
    const p=s.data.p; if(!p||!Array.isArray(m))return;
    let x=+m[0]||0,z=+m[1]||0; const l=Math.hypot(x,z); if(l>1){x/=l;z/=l;}
    p.ix=x;p.iz=z;
  });
  s.on('ping2',cb=>{if(typeof cb==='function')cb();});
  s.on('leave',()=>s.data.p&&remove(s.data.p));
  s.on('disconnect',()=>{const p=s.data.p;if(p){p.socket=null;p.gone=Date.now();p.ix=p.iz=0;}});
});
function step(r,dt,now){
  const list=[...r.players.values()];
  for(const p of list){
    if(p.gone&&now-p.gone>10000){remove(p);continue;}
    const speed=11+15/(1+Math.pow((p.h-1)/14,1.3)), k=Math.min(1,dt*10);
    p.vx+=(p.ix*speed-p.vx)*k; p.vz+=(p.iz*speed-p.vz)*k;
    p.x=Math.max(2-HALF,Math.min(HALF-2,p.x+p.vx*dt)); p.z=Math.max(1-HALF,Math.min(HALF-1,p.z+p.vz*dt));
    for(let i=0;i<FOOD;i++){
      const f=r.food[i];
      if(f&&Math.abs(f[0]-p.x)<2.5&&Math.abs(f[1]-p.z)<1.5){
        r.food[i]=null; r.due.push([now+3000,i]); io.to('r'+r.id).emit('food',i,null);
        const v=f[3]?2:1;p.got+=v;p.c+=v;if(p.c>=8){p.c-=8;p.h++;}
      }
    }
  }
  const alive=[...r.players.values()].sort((a,b)=>b.h-a.h);
  for(const a of alive) for(const b of alive){
    if(!r.players.has(a.id)||!r.players.has(b.id)||a.h<=b.h||a.safe>now||b.safe>now)continue;
    if(Math.abs(a.x-b.x)<4&&Math.abs(a.z-b.z)<2){
      a.h+=b.h;a.kills++;
      if(b.socket)b.socket.emit('dead',{by:a.name,got:b.got,kills:b.kills,h:b.h});
      remove(b); io.to('r'+r.id).emit('eaten',a.name,b.name,a.id,b.x,b.z,b.color);
    }
  }
  while(r.due.length&&r.due[0][0]<=now){const i=r.due.shift()[1];r.food[i]=food(i);io.to('r'+r.id).emit('food',i,r.food[i]);}
}
let last=Date.now(),n=0;
setInterval(()=>{
  const now=Date.now(),dt=Math.min(.1,(now-last)/1000);last=now;n++;
  for(const r of rooms.values()){
    try{
      step(r,dt,now);
      if(n%2)io.to('r'+r.id).volatile.emit('state',[...r.players.values()].map(p=>[p.id,p.name,p.color,+p.x.toFixed(2),+p.z.toFixed(2),+p.vx.toFixed(1),+p.vz.toFixed(1),p.h,p.c]));
    }catch(e){console.error('Room',r.id,e);for(const p of [...r.players.values()]){p.socket?.disconnect(true);remove(p);}}
  }
  if(n%30===0)io.emit('stats',{online:names.size,servers:rooms.size});
},1000/30);
web.listen(PORT,()=>console.log('Brick.io on http://localhost:'+PORT));
