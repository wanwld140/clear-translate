import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)('playwright');

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const own='[data-clear-translate]';
async function snapshot(page){
  return page.locator('body').evaluate(el=>{const copy=el.cloneNode(true);copy.querySelectorAll('[data-clear-translate]').forEach(n=>n.remove());return copy.innerHTML;});
}

export async function runUiRegression(options={}){
  const work=path.join(root,'work');await fs.mkdir(work,{recursive:true});
  const profile=await fs.mkdtemp(path.join(work,'ui-regression-'));
  const extension=options.extension||globalThis.process?.env.CLEAR_TRANSLATE_EXTENSION||path.join(root,'extension');
  const executablePath=options.executablePath||globalThis.process?.env.CLEAR_TRANSLATE_CHROMIUM||chromium.executablePath();
  const context=await chromium.launchPersistentContext(profile,{executablePath,headless:true,args:['--headless=new',`--disable-extensions-except=${extension}`,`--load-extension=${extension}`],viewport:{width:1440,height:1000}});
  try{
    const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');
    const html=await fs.readFile(path.join(root,'tests/fixtures/github-ui.html'),'utf8');
    await context.route('https://github.com/clear-translate-ui-test',r=>r.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto('https://github.com/clear-translate-ui-test');
    await worker.evaluate(async()=>{
      for(let i=0;i<50&&!chrome.storage;i++)await new Promise(r=>setTimeout(r,20));
      await chrome.storage.local.set({engine:'microsoft',autoEnglish:false});
      globalThis.testRequests=[];globalThis.testDelay=20;
      globalThis.fetch=async(url,options)=>{
        if(!String(url).startsWith('https://edge.microsoft.com/translate/'))throw new Error('Unexpected network request');
        const texts=JSON.parse(options.body);testRequests.push(...texts);
        await new Promise(r=>setTimeout(r,testDelay));
        return new Response(JSON.stringify(texts.map(text=>({translations:[{text:`译文：${text}`,to:'zh-Hans'}]}))),{status:200});
      };
    });
    await page.reload();
    await page.evaluate(()=>window.testSource=document.querySelector('#profile .menu-label').firstChild);
    const original=await snapshot(page);
    await page.locator('button.orb').click();
    await page.locator('#profile .translation').waitFor({timeout:5000});
    assert.equal(await page.locator('#profile .translation').textContent(),'个人资料');
    assert.equal(await page.locator('[data-login] '+own).count(),0);
    assert.equal(await page.evaluate(()=>testSource===document.querySelector('#profile .menu-label').firstChild),true);
    const bounds=await page.locator('.menu-link').evaluateAll(links=>links.map(link=>{
      const host=link.querySelector('[data-clear-translate]');if(!host)return true;
      const a=link.getBoundingClientRect(),b=host.getBoundingClientRect();
      return a.height===36&&(b.width===0||(b.left>=a.left-1&&b.right<=a.right+1&&b.top>=a.top-1&&b.bottom<=a.bottom+1));
    }));
    assert.ok(bounds.every(Boolean),'菜单译文越过点击区域或改变固定行高');
    await page.locator('#profile').click();assert.equal(await page.evaluate(()=>clicks),1);
    assert.equal(await page.locator('#name').getAttribute('placeholder'),'Enter your display name');
    assert.ok(!(await worker.evaluate(()=>testRequests)).includes('Enter your display name'),'关闭弹层中的placeholder被发送');

    await page.locator('#modal-open').click();
    await page.locator('#first p .translation').waitFor({timeout:3000});
    await page.locator('#second-open').click();
    await page.locator('#second p .translation').waitFor({timeout:3000});
    assert.equal(await page.locator('#second-close .translation').textContent(),'关闭');
    await page.locator('#second-close').click();await page.locator('#cancel').click();
    await page.locator('#popover-open').click();await page.locator('#pop-save .translation').waitFor({timeout:3000});
    await page.locator('#popover-open').click();
    await page.locator('#details summary').click();await page.locator('#details p .translation').waitFor({timeout:3000});
    await page.locator('#details summary').click();
    await page.locator('button.orb').click();
    assert.equal(await snapshot(page),original,'恢复后原DOM/属性不同');
    assert.equal(await page.locator('.translation').count(),0);

    await page.locator('button.orb').click();await page.locator('#profile .translation').waitFor();
    await page.locator('#modal-open').click();await page.locator('#name').fill('user-entered-value');
    let placeholder=await page.locator('#name').getAttribute('placeholder');
    for(let i=0;i<50&&placeholder==='Enter your display name';i++){
      await page.waitForTimeout(20);placeholder=await page.locator('#name').getAttribute('placeholder');
    }
    assert.match(placeholder,/译文/);assert.equal(await page.locator('#name').inputValue(),'user-entered-value');
    await page.locator('#name').evaluate(el=>el.setAttribute('placeholder','网站主动更新的中文提示'));
    await page.waitForTimeout(150);await page.locator('#cancel').click();
    await page.locator('button.orb').click();
    assert.equal(await page.locator('#name').getAttribute('placeholder'),'网站主动更新的中文提示');
    assert.equal(await page.locator('#name').inputValue(),'user-entered-value');

    await page.locator('button.orb').click();await worker.evaluate(()=>testDelay=350);
    await page.evaluate(()=>{
      const d=document.createElement('dialog');d.id='late';
      d.innerHTML='<p>A unique late modal request.</p><input placeholder="A unique late placeholder"><button id="late-close">Close</button>';
      document.body.append(d);d.querySelector('button').onclick=()=>d.close();d.showModal();
    });
    const requested=await worker.evaluate(async()=>{for(let i=0;i<80&&!testRequests.includes('A unique late modal request.');i++)await new Promise(r=>setTimeout(r,10));return testRequests.includes('A unique late modal request.');});
    assert.equal(requested,true);await page.locator('#late-close').click();await page.waitForTimeout(500);
    assert.equal(await page.locator('#late '+own).count(),0);
    assert.equal(await page.locator('#late input').getAttribute('placeholder'),'A unique late placeholder');
    await page.close();
    await worker.evaluate(()=>testDelay=20);
    const layout=await fs.readFile(path.join(root,'tests/fixtures/page-layout.html'),'utf8');
    for(const domain of ['mail.qq.com','antigravity.google','news.ycombinator.com']){
      const url=`https://${domain}/clear-translate-ui-test`;
      await context.route(url,r=>r.fulfill({contentType:'text/html',body:layout}));
      const site=await context.newPage();
      site.on('pageerror',error=>errors.push(error.message));
      await site.goto(url);
      if(domain==='mail.qq.com') await site.evaluate(()=>document.documentElement.setAttribute('translate','no'));
      const rowSpacing=el=>el.getBoundingClientRect().top-document.querySelector('#tight').getBoundingClientRect().top;
      const originalSpacing=await site.locator('#following').evaluate(rowSpacing);
      await worker.evaluate(()=>testRequests=[]);
      await site.locator('button.orb').click();
      await site.waitForFunction(()=>document.querySelector('#tight').title.includes('译文'));
      assert.equal(await site.locator('#following').evaluate(rowSpacing),originalSpacing);
      await site.locator('#card-body .translation').waitFor();
      await site.locator('h2 .translation').waitFor();
      await site.locator('#contents-parent .translation').waitFor();
      if(domain==='mail.qq.com'){
        assert.equal(await site.locator('.mail-list-page-wide-item '+own+',.xmail-cmp-account '+own).count(),0);
        assert.ok(!(await worker.evaluate(()=>testRequests)).some(text=>/fake mail preview|Synthetic Account/.test(text)));
        assert.equal(await site.locator('.feature-description '+own).count(),0);
      }else if(domain==='antigravity.google'){
        const description=site.locator('.feature-description');
        await description.locator('.translation').waitFor();
        assert.equal(await description.getAttribute('translate'),'no');
        await description.evaluate(el=>{
          const source='A fresh complete paragraph is split into visible words.';
          el.setAttribute('aria-label',source);
          el.replaceChildren(...source.split(' ').flatMap((word,index)=>{
            const part=document.createElement('span');
            part.setAttribute('aria-hidden','true');
            part.style.cssText='display:inline-block;position:relative';
            part.textContent=word;
            return index ? [' ',part] : [part];
          }));
        });
        assert.match(await description.locator('.translation').textContent(),/fresh complete paragraph/);
        await description.evaluate(el=>el.querySelector('span[aria-hidden]').style.visibility='hidden');
        await description.locator(own).waitFor({state:'detached'});
      }else{
        await site.locator('#mixed-comment > '+own+' .translation').waitFor();
        await site.locator('#subsequent-paragraph .translation').waitFor();
        assert.equal(await site.locator('#mixed-comment > '+own+' + #subsequent-paragraph').count(),1);
        assert.equal(await site.locator('.comhead '+own).count(),0);
        assert.ok(!(await worker.evaluate(()=>testRequests)).some(text=>text.includes("comment author's metadata")));
      }
      assert.equal(await site.locator('nav '+own+', p[translate="no"]:not(.feature-description) '+own).count(),0);
      if(domain==='mail.qq.com'){
        assert.equal(await site.locator('#fade '+own+', #new-language '+own+', #scroll-text '+own).count(),0);
        await site.locator('#fade').evaluate(el=>el.classList.add('on'));
        await site.locator('#fade .translation').waitFor();
        await site.locator('#new-language').evaluate(el=>el.lang='ja');
        await site.locator('#new-language .translation').waitFor();
        await site.locator('#later').evaluate(el=>el.scrollIntoView());
        await site.locator('#scroll-text .translation').waitFor();
        await site.locator('#scroll-text').evaluate(el=>el.textContent='Replacement text in a recycled paragraph.');
        await site.waitForFunction(()=>document.querySelector('#scroll-text [data-clear-translate]')?.shadowRoot.querySelector('.translation')?.textContent.includes('Replacement text'));
      }
      await site.locator('button.orb').click();
      assert.equal(await site.locator('#tight').getAttribute('title'),'Original hint');
      assert.equal(await site.locator('.translation').count(),0);
      await site.close();
    }
    const feed=await fs.readFile(path.join(root,'tests/fixtures/x-feed.html'),'utf8');
    await context.route('https://x.com/clear-translate-ui-test',r=>r.fulfill({contentType:'text/html',body:feed}));
    await context.route('https://abs.twimg.com/emoji/**',r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>'}));
    const x=await context.newPage();
    x.on('pageerror',error=>errors.push(error.message));
    await x.goto('https://x.com/clear-translate-ui-test');
    await x.locator('button.orb').click();
    await x.locator('#tweet .translation').waitFor();
    await x.locator('#quote + '+own+' .translation').waitFor();
    await x.locator('#card-body .translation').waitFor();
    await x.locator('#long-post .translation').waitFor();
    assert.match(await x.locator('#long-post .translation').textContent(),/🎉.*@ExampleDev/u);
    assert.ok(!(await worker.evaluate(()=>testRequests)).some(text=>text.includes('Show more')||text.includes('Screenshot description')));
    await x.locator('#show-more').click();
    assert.match(await x.locator('#long-post .translation').textContent(),/starts next week/);
    await x.locator('#reply-body .translation').waitFor();
    const currentPost=x.locator('#current-long-post .translation');
    await currentPost.waitFor();
    assert.doesNotMatch(await currentPost.textContent(),/View full post|quoted author/);
    await x.locator('#current-quote .translation').waitFor();
    await x.locator('#current-show-more').click();
    assert.match(await currentPost.textContent(),/rollout dates follow/);
    for(const id of ['article-title','article-paragraph','article-list','article-quote'])
      await x.locator('#'+id+' .translation').waitFor();
    assert.equal(await x.locator('#article-code '+own+',#article-author '+own).count(),0);
    assert.equal(await x.locator('.profile '+own+',.right '+own+',#a11y '+own).count(),0);
    assert.match(await x.locator('#stamp').getAttribute('title'),/10月28日/);
    await x.locator('#lazy').evaluate(el=>el.classList.remove('hidden'));
    await x.locator('#lazy .translation').waitFor();
    await x.locator('button.orb').click();
    assert.equal(await x.locator('#stamp').getAttribute('title'),'12:18 PM · Oct 28, 2026');
    await x.close();
    const tencentUrl='https://example.com/clear-translate-tencent-test';
    await context.route(tencentUrl,r=>r.fulfill({contentType:'text/html',body:`
      <main><p>Rejected single paragraph.</p><p>Another readable paragraph.</p>
      <p id="after-unsupported">The remaining paragraph must still translate.</p></main>`}));
    await worker.evaluate(async()=>{
      await chrome.storage.local.set({engine:'tencent'});
      globalThis.fetch=async(url,options)=>{
        if(!String(url).startsWith('https://transmart.qq.com/'))throw new Error('Unexpected network request');
        const texts=JSON.parse(options.body).source.text_list;
        return new Response(JSON.stringify(texts[0].startsWith('Rejected')
          ? {header:{ret_code:'error'}}
          : {auto_translation:['继续翻译剩余段落']}),{status:200});
      };
    });
    const tencent=await context.newPage();
    tencent.on('pageerror',error=>errors.push(error.message));
    await tencent.goto(tencentUrl);
    await tencent.locator('button.orb').click();
    await tencent.locator('#after-unsupported .translation').waitFor();
    assert.match(await tencent.locator('button.orb').getAttribute('title'),/腾讯未能识别/);
    await tencent.close();
    assert.deepEqual(errors,[]);
    return {menuBounds:true,originalTextAndClick:true,secondaryDialog:true,popover:true,details:true,exactRestore:true,inputValueProtected:true,lateResultDiscarded:true,fixedRows:true,mailPreviewProtection:true,linkedCardsAndBoxlessWrappers:true,scopedOptOut:true,animatedText:true,delayedVisibility:true,languageChange:true,scrollAndRecycle:true,forumParagraphOrder:true,xPostFormatsAndDates:true,tencentIsolatedError:true,fixtureOnly:true};
  }finally{await context.close();}
}

const cli=globalThis.process;
if(cli?.argv[1]&&path.resolve(cli.argv[1])===fileURLToPath(import.meta.url)){
  runUiRegression().then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{console.error(error);cli.exitCode=1;});
}
