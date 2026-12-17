// Only the question and language are passed here, never the dashboard credentials.
let model;
self.onmessage=async({data:{id,source,text}})=>{
 try{
  if(!model)model=(async()=>{
   const {pipeline,env}=await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1');
   env.allowLocalModels=false;
   env.backends.onnx.wasm.numThreads=1;
   return pipeline('translation',source==='he'?'wlwatkins/opus-mt-tc-big-he-en':'sivelsguy/opus-mt-en-he-onnx',{dtype:'q8',device:'wasm'});
  })();
  const translate=await model;
  const [out]=await translate(text,{max_new_tokens:128});
  self.postMessage({id,text:out.translation_text});
 }catch{model=null;self.postMessage({id,text:null})}
};