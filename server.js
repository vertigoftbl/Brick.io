// Brick.io authoritative server: the client only ever sends a direction.
const http=require('http'),fs=require('fs'),path=require('path'),{Server}=require('socket.io');
const CAP=+process.env.CAPACITY||50, PORT=+process.env.PORT||3000, REGION=process.env.REGION||'Local', ORIGIN=process.env.ORIGIN||'*';
const HALF=180, GRID=37, FOOD=GRID*GRID, RARE=+process.env.RARE||45, crypto=require('crypto'), NAME=/^[A-Za-z0-9_]{3,16}$/;
const web=http.createServer((q,r)=>{
  const u=q.url.split('?')[0];
  if(u==='/config.js'){r.writeHead(200,{'content-type':'text/javascript'});return r.end(fs.readFileSync(path.join(__dirname,'config.js')));}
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
// Accounts and friendships: Postgres when DATABASE_URL is set, otherwise data.json
let db={}, pool=null, timer=null; const invites=new Map(), FILE=path.join(__dirname,'data.json');
const sha=k=>crypto.createHash('sha256').update(k).digest('hex');
async function load(){
  if(process.env.DATABASE_URL){const {Pool}=require('pg');pool=new Pool({connectionString:process.env.DATABASE_URL});
    await pool.query('create table if not exists brick(id int primary key,data jsonb)');
    const r=await pool.query('select data from brick where id=1');if(r.rows[0])db=r.rows[0].data;
  }else if(fs.existsSync(FILE))db=JSON.parse(fs.readFileSync(FILE));
}
async function flush(){timer=null;try{
  if(pool)await pool.query('insert into brick values(1,$1) on conflict(id) do update set data=$1',[JSON.stringify(db)]);
  else fs.writeFileSync(FILE,JSON.stringify(db));}catch(e){console.error('Save failed',e.message);save();}}
const save=()=>{timer=timer||setTimeout(flush,500);};
process.on('SIGTERM',()=>flush().then(()=>process.exit()));
const owner=n=>Object.keys(db).find(i=>db[i].name?.toLowerCase()===String(n).toLowerCase());
const CONFIG=require('./config.js'), acct=i=>db[i]=db[i]||{friends:[],in:[]};
const wallet=i=>({coins:db[i]?.coins||0,owned:db[i]?.owned||[],skin:db[i]?.skin||''});
// The two halves of a split tower sit either side of the player's heading
const pieces=p=>p.split?[-2.2,2.2].map(o=>[p.x+Math.sin(p.a)*o,p.z+Math.cos(p.a)*o]):[[p.x,p.z]];
const online=i=>io.sockets.adapter.rooms.has('u'+i);
function push(i){const a=db[i];if(!a||!online(i))return;
  const inv=[];for(const [id,v] of invites){const r=rooms.get(v.room);if(v.exp<Date.now()||!r)invites.delete(id);else if(v.to===i&&db[v.from])inv.push({id,from:db[v.from].name,title:r.title||'Public server '+r.id,n:r.players.size,cap:r.cap});}
  io.to('u'+i).emit('social',{friends:a.friends.map(f=>({name:db[f].name,on:online(f)})),incoming:a.in.map(f=>db[f].name),outgoing:Object.values(db).filter(o=>o.in.includes(i)).map(o=>o.name),invites:inv});}
const without=(l,v)=>l.filter(x=>x!==v);
function social(s){
  const on=(ev,fn)=>s.on(ev,(m,cb)=>{try{const r=fn(m||{});if(typeof cb==='function')cb(r||{});}catch(e){console.error(e);}});
  let hits=[];const limited=()=>{const n=Date.now();hits=hits.filter(t=>n-t<10000);return hits.push(n)>12;};
  on('wallet',({key})=>{if(typeof key!=='string'||key.length<30)return;const i=sha(key).slice(0,24);s.data.acc=i;s.join('u'+i);return wallet(i);});
  on('shop',({act,id})=>{const i=s.data.acc;if(!i)return{err:'Not signed in yet.'};const a=acct(i),k=CONFIG.skins.hasOwnProperty(id)?CONFIG.skins[id]:null;a.owned=a.owned||[];
    if(act==='buy'){if(!k||a.owned.includes(id))return{err:'You cannot buy that.'};if((a.coins||0)<k[1])return{err:'Not enough coins.'};a.coins-=k[1];a.owned.push(id);a.skin=id;}
    else if(act==='equip'&&(id===''||a.owned.includes(id)))a.skin=id;else return{err:'You do not own that skin.'};
    save();return wallet(i);});
  on('split',()=>{const p=s.data.p,n=Date.now();if(!p)return;if(p.split)p.split=false;else if(p.h>1&&n>=p.cd){p.split=true;p.cd=n+60000;}});
  on('auth',({key,name})=>{
    if(typeof key!=='string'||key.length<30||!NAME.test(name))return{err:'Enter a username of 3 to 16 characters first.'};
    const i=sha(key).slice(0,24), o=owner(name), live=names.get(name.toLowerCase());
    if((o&&o!==i)||(!o&&live&&live.socket!==s&&s.data.acc!==i))return{err:'That username belongs to someone else.'};
    if(!db[i]&&limited())return{err:'Slow down.'};
    db[i]=db[i]||{friends:[],in:[]};db[i].name=name;s.data.acc=i;s.join('u'+i);save();push(i);db[i].friends.forEach(push);
  });
  on('friend',({act,name})=>{
    const me=s.data.acc;if(!db[me]?.name)return{err:'Open Friends to set up your profile first.'};
    if((act==='search'||act==='add')&&limited())return{err:'Too many requests. Wait a few seconds.'};
    const o=owner(name);if(!o||o===me)return{err:'No other player has claimed that name.'};
    const a=db[me],b=db[o];
    if(act==='search')return{name:b.name,on:online(o),friend:a.friends.includes(o),pending:b.in.includes(me)};
    if(act==='add'){
      if(a.friends.includes(o)||b.in.includes(me))return{err:'Already friends or requested.'};
      if(a.in.includes(o))return{err:'They already sent you a request. Accept it below.'};
      if(b.in.length>=50)return{err:'Their request list is full.'};
      b.in.push(me);io.to('u'+o).emit('notice',a.name+' sent you a friend request');
    }else if(act==='accept'){if(!a.in.includes(o))return;a.in=without(a.in,o);a.friends.push(o);b.friends.push(me);io.to('u'+o).emit('notice',a.name+' accepted your request');}
    else if(act==='decline')a.in=without(a.in,o);
    else if(act==='cancel')b.in=without(b.in,me);
    else if(act==='remove'){a.friends=without(a.friends,o);b.friends=without(b.friends,me);}
    else return;
    save();push(me);push(o);
  });
  on('invite',({name})=>{
    const me=s.data.acc,p=s.data.p,o=owner(name);
    if(!db[me]?.name||!p)return{err:'Open Friends to set up your profile first.'};
    if(!o||!db[me].friends.includes(o)||!online(o))return{err:'That friend is not online.'};
    if(p.room.players.size>=p.room.cap)return{err:'This server is full.'};
    if([...invites.values()].some(v=>v.from===me&&v.to===o&&v.room===p.room.id&&v.exp>Date.now()))return{err:'Already invited.'};
    invites.set(crypto.randomUUID(),{from:me,to:o,room:p.room.id,exp:Date.now()+120000});io.to('u'+o).emit('notice',db[me].name+' invited you to play');push(o);
  });
  on('noinvite',({id})=>{if(invites.get(id)?.to===s.data.acc){invites.delete(id);push(s.data.acc);}});
  s.on('disconnect',()=>{const i=s.data.acc;if(i&&db[i])setTimeout(()=>db[i].friends.forEach(push),100);});
}
setInterval(()=>{for(const [id,v] of invites)if(v.exp<Date.now()){invites.delete(id);push(v.to);}},5000);
io.on('connection',s=>{
  social(s);
  s.on('check',(n,cb)=>{if(typeof cb==='function')cb(NAME.test(n)&&!names.has(String(n).toLowerCase())&&(!owner(n)||owner(n)===s.data.acc));});
  s.on('join',m=>{
    if(s.data.p)return;
    const {name,color,token,code,create,invite}=m||{};
    if(!NAME.test(name))return s.emit('refused','Use 3 to 16 letters, numbers or underscores.');
    const key=name.toLowerCase(), old=names.get(key);
    if(old){
      if(token&&old.token===token){
        if(old.socket&&old.socket!==s){old.socket.data.p=null;old.socket.disconnect(true);}
        old.socket=s;old.gone=0;return welcome(old);}
      return s.emit('refused','That username is taken.');
    }
    const o=owner(name);if(o&&o!==s.data.acc)return s.emit('refused','That username belongs to someone else.');
    let room;
    if(invite){
      const v=invites.get(invite);room=v&&v.to===s.data.acc&&v.exp>Date.now()&&rooms.get(v.room);
      if(!room)return s.emit('refused','That invitation has expired.');
      if(room.players.size>=room.cap)return s.emit('refused','That server is full.');
      invites.delete(invite);push(s.data.acc);
    }else if(create){
      room=makeRoom({code:newCode(),title:String(create.title||'').replace(/[^\w ]/g,'').slice(0,24)||name+' server',cap:Math.max(2,Math.min(CAP,create.cap|0||CAP))});
    }else if(code){
      const now=Date.now();s.data.tries=(s.data.tries||[]).filter(t=>now-t<30000);
      if(s.data.tries.length>=6)return s.emit('refused','Too many attempts. Wait 30 seconds.');
      room=[...rooms.values()].find(r=>r.code===String(code).toUpperCase());
      if(!room){s.data.tries.push(now);return s.emit('refused','No active server has that code.');}
      if(room.players.size>=room.cap)return s.emit('refused','That server is full.');
    }else room=findRoom();
    const p={id:require('crypto').randomUUID().slice(0,8),token:require('crypto').randomUUID(),socket:s,name,key,
      color:/^#[0-9a-f]{6}$/i.test(color)?color:'#e3000b',room,x:rnd(),z:rnd(),vx:0,vz:0,a:0,split:false,cd:0,acc:s.data.acc,skin:db[s.data.acc]?.skin||'',ix:0,iz:0,h:1,c:0,got:0,kills:0,safe:Date.now()+3000,gone:0};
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
    p.x=Math.max(4-HALF,Math.min(HALF-4,p.x+p.vx*dt)); p.z=Math.max(4-HALF,Math.min(HALF-4,p.z+p.vz*dt));
    if(Math.hypot(p.vx,p.vz)>1){const d=Math.atan2(-p.vz,p.vx)-p.a;p.a+=Math.atan2(Math.sin(d),Math.cos(d))*k;}
    const at=pieces(p);
    for(let i=0;i<FOOD;i++){
      const f=r.food[i];
      if(f&&at.some(([x,z])=>Math.hypot(f[0]-x,f[1]-z)<2.3)){
        r.food[i]=null; r.due.push([now+3000,i]); io.to('r'+r.id).emit('food',i,null,p.id,f[3]);
        const v=f[3]?2:1;p.got+=v;p.c+=v;if(p.c>=8){p.c-=8;p.h++;}
      }
    }
  }
  const alive=[...r.players.values()].sort((a,b)=>b.h-a.h);
  for(const a of alive) for(const b of alive){
    if(!r.players.has(a.id)||!r.players.has(b.id)||a.h<=b.h||a.safe>now||b.safe>now)continue;
    if(pieces(a).some(([x,z])=>pieces(b).some(([u,v])=>Math.hypot(x-u,z-v)<3.2))){
      a.h+=b.h;a.kills++;
      if(b.acc){const w=acct(b.acc);w.coins=(w.coins||0)+b.h;save();}
      if(b.socket)b.socket.emit('dead',{by:a.name,got:b.got,kills:b.kills,h:b.h,earned:b.acc?b.h:0,...wallet(b.acc)});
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
      if(n%2)io.to('r'+r.id).volatile.emit('state',[...r.players.values()].map(p=>[p.id,p.name,p.color,+p.x.toFixed(2),+p.z.toFixed(2),+p.vx.toFixed(1),+p.vz.toFixed(1),p.h,p.c,+p.a.toFixed(2),p.split?1:0,p.skin,Math.max(0,Math.ceil((p.cd-now)/1000))]));
    }catch(e){console.error('Room',r.id,e);for(const p of [...r.players.values()]){p.socket?.disconnect(true);remove(p);}}
  }
  if(n%30===0)io.emit('stats',{online:names.size,servers:rooms.size});
},1000/30);
load().then(()=>web.listen(PORT,()=>console.log('Brick.io on http://localhost:'+PORT))).catch(e=>{console.error('Database error',e.message);process.exit(1);});
