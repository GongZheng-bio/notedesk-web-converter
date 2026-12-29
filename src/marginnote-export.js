import md5 from './vendor/md5.js';
import {makePdfWithLinkReport} from './pdf.js';
import {zipCompact} from './archive.js';

const now = () => Date.now() / 1000 - 978307200;
const uuid = () => crypto.randomUUID().toUpperCase();
const hex = bytes => [...bytes].map(n => n.toString(16).padStart(2, '0')).join('');
const md5hex = bytes => hex(md5(bytes));
const encoder = new TextEncoder();

export const marginPdfFingerprint = md5hex;
export const marginCardFingerprint = fields => md5hex(encoder.encode(JSON.stringify(fields)));

const schema = `
CREATE TABLE ZACTIVITY ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZVISITED INTEGER, ZTIME TIMESTAMP, ZACTION VARCHAR, ZAUTHOR VARCHAR, ZINFO VARCHAR, ZNEWTEXT VARCHAR, ZNOTEID VARCHAR, ZTOPICID VARCHAR, ZNEWMEDIA BLOB );
CREATE TABLE ZBOOK ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZLASTVISIT TIMESTAMP, ZAUTHOR VARCHAR, ZBOOKURL VARCHAR, ZCURRENTTOPICID VARCHAR, ZFILE VARCHAR, ZMD5 VARCHAR, ZMD5LONG VARCHAR, ZPATH VARCHAR, ZTHUMBNAIL BLOB );
CREATE TABLE ZBOOKCOMMENT ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZCOMMENTCLOSE INTEGER, ZHASNOTES INTEGER, ZLIKECOUNT INTEGER, ZUNLIKECOUNT INTEGER, ZUSERLIKE INTEGER, ZDATE TIMESTAMP, ZBOOKMARK VARCHAR, ZBOOKMD5 VARCHAR, ZCACHEDLIKEID VARCHAR, ZCOMMENTID VARCHAR, ZCOMMENTTEXT VARCHAR, ZMARKNOTEID VARCHAR, ZNOTEFILENAME VARCHAR, ZNOTELINKS VARCHAR, ZPARENTCOMMENTID VARCHAR, ZTOPICID VARCHAR, ZUSERID VARCHAR );
CREATE TABLE ZBOOKCONFIG ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZCURRPAGE INTEGER, ZCURRPAGEOFF INTEGER, ZSYNCMODE INTEGER, ZUSNFTS INTEGER, ZUSNPROPERTIES INTEGER, ZCURRPAGEPERCENT FLOAT, ZFONTSCALE FLOAT, ZCLOUDURL VARCHAR, ZFONTNAME VARCHAR, ZMD5 VARCHAR, ZMD5LONG VARCHAR, ZOPTIONS VARCHAR, ZTAGLIST VARCHAR, ZTITLE VARCHAR );
CREATE TABLE ZBOOKNOTE ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZENDPAGE INTEGER, ZMINDCLOSE INTEGER, ZSTARTPAGE INTEGER, ZTYPE INTEGER, ZUSNFTS INTEGER, ZUSNPROPERTIES INTEGER, ZZINDEX INTEGER, ZHIGHLIGHT_DATE TIMESTAMP, ZNOTE_DATE TIMESTAMP, ZAUTHOR VARCHAR, ZBOOKMD5 VARCHAR, ZCHILDMAPNOTEID VARCHAR, ZENDPOS VARCHAR, ZEVERNOTEID VARCHAR, ZGROUPNOTEID VARCHAR, ZHIGHLIGHT_STYLE VARCHAR, ZHIGHLIGHT_TEXT VARCHAR, ZMEDIA_LIST VARCHAR, ZMINDLINKS VARCHAR, ZMINDPOS VARCHAR, ZNOTEID VARCHAR, ZNOTES_TEXT VARCHAR, ZNOTETITLE VARCHAR, ZRECOGNIZE_MEDIA VARCHAR, ZRECOGNIZE_TEXT VARCHAR, ZSTARTPOS VARCHAR, ZTOPICID VARCHAR, ZHIGHLIGHT_PIC BLOB, ZHIGHLIGHTS BLOB, ZNOTES BLOB );
CREATE TABLE ZBOOKNOTESYNC ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZENDPAGE INTEGER, ZSTARTPAGE INTEGER, ZENDPOS VARCHAR, ZEVERNOTEID VARCHAR, ZGROUPNOTEID VARCHAR, ZHIGHLIGHT_STYLE VARCHAR, ZHIGHLIGHT_TEXT VARCHAR, ZMINDLINKS VARCHAR, ZMINDPOS VARCHAR, ZNOTEID VARCHAR, ZNOTETITLE VARCHAR, ZSTARTPOS VARCHAR, ZTOPICID VARCHAR, ZHIGHLIGHT_PIC BLOB, ZHIGHLIGHTS BLOB, ZNOTES BLOB );
CREATE TABLE ZBOOKTAG ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZTAGCLOSE INTEGER, ZUSN INTEGER, ZSYNCHASH VARCHAR, ZTAGID VARCHAR, ZTAGLINKS VARCHAR, ZTAGNAME VARCHAR );
CREATE TABLE ZEPUBRANGE ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZVIEWHEIGHT INTEGER, ZVIEWWIDTH INTEGER, ZFONTSIZE FLOAT, ZVERSION FLOAT, ZBOOKMD5 VARCHAR, ZFONTNAME VARCHAR, ZRANGEDATA BLOB );
CREATE TABLE ZMEDIA ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZMD5 VARCHAR, ZDATA BLOB, ZTHUMBNAIL BLOB );
CREATE TABLE ZSETTING ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZLASTSYNCUSN INTEGER, ZBOOKOPENING VARCHAR, ZLASTBOOKMD5 VARCHAR, ZLASTTOPICTITLE VARCHAR, ZLASTLINKSYNINFO BLOB, ZLASTPROMPTINFO BLOB, ZUISTATUS BLOB );
CREATE TABLE ZTOPIC ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZTOPICFLAGS INTEGER, ZUSNFTS INTEGER, ZUSNPROPERTIES INTEGER, ZDATE TIMESTAMP, ZHISTORYDATE TIMESTAMP, ZLASTVISIT TIMESTAMP, ZAUTHOR VARCHAR, ZBOOKLIST VARCHAR, ZEVERNOTEID VARCHAR, ZEXPORTEVERNOTEID VARCHAR, ZFORUMID VARCHAR, ZFORUMOWNER VARCHAR, ZHASHTAGS VARCHAR, ZLOCALBOOKMD5 VARCHAR, ZMINDLINKS VARCHAR, ZTAGLIST VARCHAR, ZTITLE VARCHAR, ZTOPICID VARCHAR, ZDELNOTES BLOB, ZTHUMBNAILS BLOB, ZISCHINA INTEGER, ZISLINK INTEGER, ZPRIVATEFORUM INTEGER, ZSYNCDIRTY INTEGER, ZSYNCMODE INTEGER );
CREATE TABLE ZUSER ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZEMAILVERIFIED INTEGER, ZHASPROFILE INTEGER, ZTIMESTAMP TIMESTAMP, ZDISPLAYNAME VARCHAR, ZEMAIL VARCHAR, ZFACEBOOKFRIENDS VARCHAR, ZFACEBOOKID VARCHAR, ZUSERID VARCHAR, ZUSERNAME VARCHAR, ZPROFILEMEDIUM BLOB, ZPROFILESMALL BLOB );
CREATE TABLE Z_PRIMARYKEY (Z_ENT INTEGER PRIMARY KEY, Z_NAME VARCHAR, Z_SUPER INTEGER, Z_MAX INTEGER);
CREATE TABLE Z_METADATA (Z_VERSION INTEGER PRIMARY KEY, Z_UUID VARCHAR(255), Z_PLIST BLOB);
CREATE TABLE Z_MODELCACHE (Z_CONTENT BLOB);
CREATE INDEX Z_Book_md5 ON ZBOOK (ZMD5 COLLATE BINARY ASC);
CREATE INDEX Z_Book_md5long ON ZBOOK (ZMD5LONG COLLATE BINARY ASC);
CREATE INDEX Z_BookConfig_md5 ON ZBOOKCONFIG (ZMD5 COLLATE BINARY ASC);
CREATE INDEX Z_BookConfig_md5long ON ZBOOKCONFIG (ZMD5LONG COLLATE BINARY ASC);
CREATE INDEX Z_BookNote_bookmd5 ON ZBOOKNOTE (ZBOOKMD5 COLLATE BINARY ASC);
CREATE INDEX Z_BookNote_noteid ON ZBOOKNOTE (ZNOTEID COLLATE BINARY ASC);
CREATE INDEX Z_BookNote_topicid ON ZBOOKNOTE (ZTOPICID COLLATE BINARY ASC);
CREATE INDEX Z_Topic_topicid ON ZTOPIC (ZTOPICID COLLATE BINARY ASC);
CREATE INDEX Z_Topic_localbookmd5 ON ZTOPIC (ZLOCALBOOKMD5 COLLATE BINARY ASC);
CREATE INDEX Z_Media_md5 ON ZMEDIA (ZMD5 COLLATE BINARY ASC);
`;

function insert(db, table, columns, values) {
  const stmt = db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
  stmt.run(values);
  stmt.free();
}

export async function exportMarginNote(model, {title = model.name, nativeText = false} = {}) {
  const hasCard = item => item.kind === 'text' && Boolean(item.text);
  const pdfModel = nativeText ? {...model,pages:model.pages.map(page=>({...page,annotations:page.annotations.filter(item=>!hasCard(item))}))} : model;
  const {bytes:pdf,omittedLinks,omittedPageLinks,omittedPdfOutlines,warnings,pdfPageRecords}=await makePdfWithLinkReport(pdfModel,pdfModel.pageOrder,{preserveOutlines:true,verifyPages:true});
  const bytes = new Uint8Array(pdf);
  const short = md5hex(bytes);
  const long = short;
  const topicId = uuid();
  const flattenedCards = {};
  const nativeTextCards = {};
  const SQL = globalThis.process?.versions?.node
    ? await (await import('./vendor/sql-wasm-node.js')).default()
    : await (await import('./vendor/sql-wasm-inline.js')).default();
  const db = new SQL.Database();
  db.run(schema);
  const ts = now();
  for (const [ent,name,max] of [[1,'Activity',0],[2,'Book',0],[3,'BookComment',0],[4,'BookConfig',1],[5,'BookNote',0],[6,'BookNoteSync',0],[7,'BookTag',0],[8,'EpubRange',0],[9,'Media',0],[10,'Setting',0],[11,'Topic',1],[12,'User',0]]) insert(db, 'Z_PRIMARYKEY', ['Z_ENT','Z_NAME','Z_SUPER','Z_MAX'], [ent,name,0,max]);
  insert(db, 'Z_METADATA', ['Z_VERSION','Z_UUID','Z_PLIST'], [1, uuid(), new Uint8Array()]);
  insert(db, 'ZTOPIC', ['Z_PK','Z_ENT','Z_OPT','ZTOPICFLAGS','ZUSNFTS','ZUSNPROPERTIES','ZDATE','ZHISTORYDATE','ZLASTVISIT','ZAUTHOR','ZBOOKLIST','ZLOCALBOOKMD5','ZTITLE','ZTOPICID','ZISCHINA','ZISLINK','ZPRIVATEFORUM','ZSYNCDIRTY','ZSYNCMODE'], [1,11,1,0,0,0,ts,ts,ts,'',long,long,title,topicId,0,0,0,1,0]);
  let nativeCards=0, flattenedObjects=0;
  const objectEncoding=[];
  for (const [i,physical] of model.pageOrder.entries()) {
    const page = model.pages[physical-1];
    const pdfPage = pdfModel.pages[physical-1];
    flattenedObjects+=pdfPage.annotations.length;
    for (const [index,item] of page.annotations.entries()) {
      const pageNumber=i+1;
      const card=hasCard(item);
      const trace={page:pageNumber,sourcePage:physical,modelObject:index+1,sourceObjectId:item.sourceId,
        modelKind:item.kind,method:card ? (nativeText ? 'native-layer' : 'pdf-background+native-card') : 'pdf-background',
        targetObjects:[],appVerification:'not-tested'};
      objectEncoding.push(trace);
      if (!card) continue;
      const id=uuid(), cardTitle=item.text.slice(0,120);
      trace.targetObjects.push({page:pageNumber,targetObjectId:id,kind:'card'});
      const [x,y,right,bottom] = item.rect ?? [0,0,0,0];
      const start=`${x},${y}`, end=`${right},${bottom}`, mindPos=';;;900.000000,0.000000';
      insert(db, 'ZBOOKNOTE', ['Z_PK','Z_ENT','Z_OPT','ZSTARTPAGE','ZENDPAGE','ZTYPE','ZNOTE_DATE','ZBOOKMD5','ZNOTEID','ZNOTETITLE','ZNOTES_TEXT','ZSTARTPOS','ZENDPOS','ZTOPICID','ZMINDPOS'], [++nativeCards,5,1,pageNumber,pageNumber,256,ts,short,id,cardTitle,item.text,start,end,topicId,mindPos]);
      flattenedCards[id]=marginCardFingerprint([topicId,pageNumber,pageNumber,cardTitle,item.text,start,end,mindPos]);
      if(nativeText) nativeTextCards[id]={fontSize:item.fontSize,color:item.color,opacity:item.opacity,fontKey:item.fontKey};
    }
  }
  for (const card of model.marginRetainedCards??[]) {
    const page=model.pageOrder.indexOf(card.page)+1;
    const endPage=model.pageOrder.indexOf(card.endPage)+1;
    if (!page || !endPage) continue;
    const {id,title,text,start,end,mindPos}=card;
    insert(db,'ZBOOKNOTE',['Z_PK','Z_ENT','Z_OPT','ZSTARTPAGE','ZENDPAGE','ZTYPE','ZNOTE_DATE','ZBOOKMD5','ZNOTEID','ZNOTETITLE','ZNOTES_TEXT','ZSTARTPOS','ZENDPOS','ZTOPICID','ZMINDPOS'],
      [++nativeCards,5,1,page,endPage,256,ts,short,id,title,text,start,end,topicId,mindPos]);
    flattenedCards[id]=marginCardFingerprint([topicId,page,endPage,title,text,start,end,mindPos]);
  }
  const options={maxPageNo:model.pageOrder.length};
  if (nativeCards && nativeText) options.noteDeskNativeTextCards={version:2,pdf:short,cards:nativeTextCards};
  if (nativeCards && !nativeText) options.noteDeskFlattenedCards={version:1,pdf:short,cards:flattenedCards};
  insert(db, 'ZBOOKCONFIG', ['Z_PK','Z_ENT','Z_OPT','ZCURRPAGE','ZCURRPAGEOFF','ZSYNCMODE','ZUSNFTS','ZUSNPROPERTIES','ZCURRPAGEPERCENT','ZFONTSCALE','ZMD5','ZMD5LONG','ZOPTIONS','ZTITLE'], [1,4,1,1,0,0,0,0,0,1,short,long,JSON.stringify(options),title]);
  db.run('UPDATE Z_PRIMARYKEY SET Z_MAX=? WHERE Z_ENT=5',[nativeCards]);
  db.run('VACUUM');
  const database = db.export();
  db.close();
  const folder = 'MN4Sample';
  const pdfName = `${folder}/${title}.pdf`;
  const dbName = `${title}.marginnotes`;
  const archive = await zipCompact([[pdfName,bytes],[dbName,database]]);
  const method=pdf===model.originalPdf ? 'original-bytes' : 'rebuilt';
  const pdfBackgrounds=model.pageOrder.map((sourcePage,index)=>({
    page:index+1,resource:pdfName,resourcePage:index+1,method,
    flattenedObjects:pdfModel.pages[sourcePage-1].annotations.length,
  }));
  return {bytes:archive,companionPdf:bytes,pdfPageRecords,pdfBackgrounds,pdfResources:new Map([[pdfName,bytes]]),pdfBackgroundPages:pdfBackgrounds.length,nativeCards,flattenedObjects,objectEncoding,omittedLinks,omittedPageLinks,omittedPdfOutlines,warnings:[...warnings,'如果 MarginNote 提示找不到 PDF，请点「重新链接源文件」，并选择本次转换下载的配套 PDF。仅在确认选中的是同一转换结果的配套 PDF 后，再继续绑定。']};
}
