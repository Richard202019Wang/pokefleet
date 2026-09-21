'use strict';
// Fragment navigation does not replace the document or change its workspace.
function sameDocumentSource(source,current){
 try{const a=new URL(source),b=new URL(current);a.hash='';b.hash='';return a.href===b.href;}catch{return false;}
}
module.exports={sameDocumentSource};
